require('dotenv').config();
const app = require('./app');
const { migrate } = require('./migrate');
const { startWorker } = require('./worker');
const { pool } = require('./db');
const { emailQueue } = require('./queue');

(async () => {
  await migrate();
  const server = app.listen(process.env.PORT || 3000, () => console.log('API listening on', process.env.PORT || 3000));
  server.keepAliveTimeout = 65000;
  const worker = process.env.EMBED_WORKER === 'false' ? null : startWorker();
  const stop = async () => { server.close(); await worker?.close(); await emailQueue.close(); await pool.end(); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
})();
