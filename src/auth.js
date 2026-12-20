const jwt = require('jsonwebtoken');
const SECRET = process.env.JWT_SECRET || 'dev-secret';

const sign = (u) => jwt.sign({ sub: u.id, role: u.role, name: u.name }, SECRET, { expiresIn: '7d' });

// Stateless JWT auth: no DB hit per request (important for throughput)
function authenticate(req, res, next) {
  const h = req.get('authorization') || '';
  if (!h.startsWith('Bearer ')) return res.status(401).json({ error: 'Missing bearer token' });
  try {
    const p = jwt.verify(h.slice(7), SECRET);
    req.user = { id: p.sub, role: p.role, name: p.name };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// RBAC guard
const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user.role) ? next() : res.status(403).json({ error: `Requires role: ${roles.join(' or ')}` });

module.exports = { sign, authenticate, requireRole };
