const fs = require('fs');
const path = require('path');
const { pool } = require('./db');
async function migrate() {
  await pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  console.log('migration ok');
}
module.exports = { migrate };
