// -----------------------------------------------------------------------------
// The SDK handlers, every one registered BEFORE connect(), each delegating to
// the WaterApp. Kept apart from index.js so the tests run the same wiring on
// the SDK's fake Gladys.
// -----------------------------------------------------------------------------

import { ACTIONS } from './constants.js';

export function wire(gladys, app, logger) {
  // Discovery: the locations already read (no extra call).
  gladys.onScanRequest(() => app.publishDiscovered({ force: true }));

  // A device was created: send its current values now.
  gladys.onDeviceCreated(() => app.publishStates());

  // Configuration screen buttons.
  gladys.onAction(ACTIONS.TEST, () => app.testConnection());
  gladys.onAction(ACTIONS.SEARCH, (fields) => app.search(fields));

  // Configuration changed by the user.
  gladys.onConfigUpdated(async (config) => {
    logger.info('Configuration updated: restarting');
    await app.start(config);
  });

  // A reconnection keeps the pause and the instants of the last reads; it
  // publishes the status, the Discovery tab and the current values again
  // (Gladys keeps them in memory only). A configuration Gladys does not give
  // is asked again by a timer (1 minute, then more and more spaced).
  gladys.on('connected', async () => {
    try {
      await app.connect(() => gladys.getConfig());
    } catch (err) {
      logger.error(`Start failed: ${String(err?.message).slice(0, 200)}`);
    }
  });
  gladys.on('disconnected', () => app.pause());
}
