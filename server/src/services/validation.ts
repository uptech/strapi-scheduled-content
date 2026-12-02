import type { Core, UID } from '@strapi/strapi';
import type { Target } from './schedule';

const isEmpty = (value: unknown) =>
  value === null || value === undefined || (Array.isArray(value) && value.length === 0);

const formatPath = (path: unknown) => (Array.isArray(path) ? path.join('.') : String(path ?? ''));

/**
 * Paths of required media, relations, components and dynamic zones that are
 * empty, including inside components and dynamic zones. Strapi's entity
 * validator treats media and relations as `yup.mixed()` and never checks them,
 * so without this a draft with a missing required image would publish.
 */
const findEmptyRequired = (
  strapi: Core.Strapi,
  schema: { attributes?: Record<string, any> } | undefined,
  data: Record<string, any> | null | undefined,
  path: (string | number)[] = []
): string[] => {
  const empty: string[] = [];

  for (const [name, attribute] of Object.entries(schema?.attributes ?? {})) {
    const fieldPath = [...path, name];
    const value = data?.[name];

    if (['media', 'relation', 'component', 'dynamiczone'].includes(attribute.type)) {
      if (attribute.required && isEmpty(value)) {
        empty.push(formatPath(fieldPath));
        continue;
      }
    }

    if (attribute.type === 'component' && value) {
      const component = strapi.components[attribute.component];
      const items = attribute.repeatable ? value : [value];
      items.forEach((item: Record<string, any>, index: number) => {
        const itemPath = attribute.repeatable ? [...fieldPath, index] : fieldPath;
        empty.push(...findEmptyRequired(strapi, component, item, itemPath));
      });
    }

    if (attribute.type === 'dynamiczone' && Array.isArray(value)) {
      value.forEach((item: Record<string, any>, index: number) => {
        const component = item?.__component && strapi.components[item.__component];
        if (component) {
          empty.push(...findEmptyRequired(strapi, component, item, [...fieldPath, index]));
        }
      });
    }
  }

  return empty;
};

/**
 * Checks a draft the way the admin's Publish button does before it's
 * published. `strapi.documents().publish()` on its own only checks required
 * scalar fields, so a scheduled publish could otherwise go live with a
 * missing required image or relation.
 *
 * Adapted from strapi-plugin-publisher's validate-before-scheduling
 * middleware (MIT): Strapi's entity validator for scalar fields, plus a walk
 * over the schema for the required fields it skips.
 */
export default ({ strapi }: { strapi: Core.Strapi }) => ({
  /**
   * The fields that stop the target's draft from being published, or `null`
   * if there's no draft. An empty list means it can be published.
   */
  async findPublishProblems(target: Target): Promise<string[] | null> {
    const uid = target.contentType as UID.ContentType;
    const model = strapi.contentType(uid);

    // The same deep populate the Content Manager edit view loads, so media and
    // relations nested in components and dynamic zones are present to check.
    // The populate builder is a factory function, which the Service type doesn't model.
    const populateBuilder = strapi.plugin('content-manager').service('populate-builder') as any;
    const populate = await populateBuilder(uid).populateDeep(Infinity).build();

    // Narrowed to a single content type; the generic UID union is too wide for TS.
    const documents = strapi.documents(uid) as any;
    const params = {
      documentId: target.targetDocumentId,
      ...(target.targetLocale ? { locale: target.targetLocale } : {}),
      populate,
    };

    const draft = await documents.findOne({ ...params, status: 'draft' });
    if (!draft) return null;

    // Passed to the validator so a republish isn't flagged as a duplicate of
    // its own published version by unique fields.
    const published = await documents.findOne({ ...params, status: 'published' });

    const problems = new Set<string>();
    // The runtime takes the existing entity as a 4th argument, but the types omit it.
    const entityValidator = strapi.entityValidator as any;
    try {
      await entityValidator.validateEntityCreation(
        model,
        draft,
        { isDraft: false, locale: draft.locale },
        published ?? undefined
      );
    } catch (error) {
      const details = (error as any)?.details?.errors;
      if (!Array.isArray(details)) throw error;
      for (const detail of details) problems.add(formatPath(detail.path ?? detail.name));
    }

    for (const path of findEmptyRequired(strapi, model, draft)) problems.add(path);

    return [...problems];
  },
});
