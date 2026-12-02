import type { Core } from '@strapi/strapi';
import { blockInvalidScheduledEdits } from './block-invalid-scheduled-edits';
import { PLUGIN_ID } from './pluginId';

export default ({ strapi }: { strapi: Core.Strapi }) => {
  // Registered even when this instance's poller is disabled: another instance
  // may still run the schedule.
  strapi.documents.use(blockInvalidScheduledEdits(strapi));

  if (!strapi.plugin(PLUGIN_ID).config('importPublisherActions')) return;

  // Runs after the DB connects but before schema sync drops tables of
  // uninstalled plugins — the last moment strapi-plugin-publisher's rows exist.
  strapi.hook('strapi::content-types.beforeSync').register(() =>
    strapi.plugin(PLUGIN_ID).service('publisher-import').stage()
  );
};
