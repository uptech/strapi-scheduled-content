import type { Core, Modules } from '@strapi/strapi';
import { errors } from '@strapi/utils';
import { ACTION_UID, PLUGIN_ID } from './pluginId';
import { isLocalized } from './utils';

/**
 * Rejects a save that would leave an entry unpublishable while a publish is
 * scheduled for it, naming the fields to fix. Without this the schedule stays
 * and only fails when it runs, long after the editor has moved on.
 *
 * The save runs inside a transaction and the entry is checked afterwards, so
 * the check sees the entry exactly as saved, media and relations included,
 * and a rejected save is rolled back.
 */
export const blockInvalidScheduledEdits =
  (strapi: Core.Strapi): Modules.Documents.Middleware.Middleware =>
  async (context, next) => {
    if (context.action !== 'update') return next();

    const params = context.params as { documentId?: string; locale?: string };
    if (!params?.documentId) return next();

    const target = {
      contentType: context.uid,
      targetDocumentId: params.documentId,
      targetLocale: isLocalized(strapi, context.uid) && params.locale ? params.locale : null,
    };

    const scheduledPublishes = await strapi.db.query(ACTION_UID).count({
      where: { ...target, action: 'publish', status: 'pending' },
    });
    if (scheduledPublishes === 0) return next();

    return strapi.db.transaction(async () => {
      const result = await next();

      const problems = await strapi.plugin(PLUGIN_ID).service('validation').findPublishProblems(target);
      if (problems?.length) {
        throw new errors.ValidationError(
          `This entry is scheduled to publish. Fix these fields, or clear the schedule, before saving: ${problems.join(', ')}`,
          {
            errors: problems.map((path: string) => ({
              path: path.split('.'),
              message: 'Required for the scheduled publish',
              name: 'ValidationError',
            })),
          }
        );
      }

      return result;
    });
  };
