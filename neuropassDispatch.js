'use strict';
const np = require('./neuropass');

module.exports = function dispatch(storage, env = process.env, drain = np.drain) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const ticket = req.get('x-np-dispatch');
    if (!/^[a-f0-9]{64}$/.test(ticket || '')) return res.sendStatus(401);
    if (!storage || env.VERCEL_ENV !== 'production' || env.NEUROPASS_SYNC_ENABLED !== 'true')
      return res.sendStatus(503);
    try {
      // Bind only the worker to the managed event. Staff QR lookup stays independent.
      const worker = {...env, NEUROPASS_MANAGED:'true'};
      if (new URL(env.SUPABASE_URL).origin !== 'https://ghscjceldahdeesokvgt.supabase.co' ||
          !np.config(worker)) return res.sendStatus(503);
      if (await storage.rpc('np_consume_dispatch',{ticket}) !== true) return res.sendStatus(403);
      const {processed, acknowledged} = await drain(storage,worker);
      return res.status(processed === acknowledged ? 204 : 502).end();
    } catch {
      return res.sendStatus(503);
    }
  };
};
