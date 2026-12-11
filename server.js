require('dotenv').config();
const fs = require('fs');
const { exec } = require('child_process');
const path = require('path');
const express = require('express');
const session = require('express-session');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const { parse } = require('csv-parse/sync');
const { User, Product, Sale } = require('./models');

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(session({
  secret: process.env.SESSION_SECRET || 'change-me',
  resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, maxAge: 8 * 3600 * 1000 }
}));

// ---------------------------------------------------------------- helpers
app.use((req, res, next) => {
  res.locals.user = req.session.user || null;
  res.locals.flash = req.session.flash || [];
  delete req.session.flash;
  res.locals.rwf = n => Math.round(n || 0).toLocaleString('en-US') + ' RWF';
  res.locals.json = o => JSON.stringify(o).replace(/</g, '\\u003c');
  next();
});
const flash = (req, cat, msg) => { (req.session.flash ||= []).push({ cat, msg }); };
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const iso = d => d.toISOString().slice(0, 10);
const toDate = s => new Date(s + 'T00:00:00Z');
const addDays = (d, n) => new Date(d.getTime() + n * 86400000);
const todayStr = () => new Date().toLocaleDateString('en-CA');          // local date, YYYY-MM-DD
const validISO = s => (/^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(toDate(s))) ? s : null;

function getRange(req) {
  const t = toDate(todayStr());
  return {
    from: validISO(req.query.from) || iso(addDays(t, -29)),
    to: validISO(req.query.to) || iso(t)
  };
}

const auth = (...roles) => async (req, res, next) => {
  try {
    if (!req.session.user) return res.redirect('/login');
    const u = await User.findById(req.session.user.id).lean();      // deleted or changed users take effect immediately
    if (!u) return req.session.destroy(() => res.redirect('/login'));
    req.session.user.role = u.role;
    req.session.user.username = u.username;
    res.locals.user = req.session.user;
    if (roles.length && !roles.includes(u.role)) {
      flash(req, 'error', 'You do not have permission to open that page.');
      return res.redirect('/');
    }
    next();
  } catch (e) { next(e); }
};

const inRange = (a, b) => ({ saleDate: { $gte: toDate(a), $lte: toDate(b) } });
const revenue = async (a, b) => {
  const r = await Sale.aggregate([{ $match: inRange(a, b) }, { $group: { _id: null, t: { $sum: '$total' } } }]);
  return r[0]?.t || 0;
};

// ---------------------------------------------------------------- auth
app.get('/login', (req, res) => res.render('login'));
app.post('/login', wrap(async (req, res) => {
  const u = await User.findOne({ username: (req.body.username || '').trim() });
  if (u && await bcrypt.compare(req.body.password || '', u.passwordHash)) {
    req.session.user = { id: u._id.toString(), username: u.username, role: u.role };
    return res.redirect('/');
  }
  flash(req, 'error', 'Invalid username or password.');
  res.redirect('/login');
}));
app.get('/logout', (req, res) => req.session.destroy(() => res.redirect('/login')));
app.get('/', auth(), (req, res) =>
  res.redirect(['admin', 'manager'].includes(req.session.user.role) ? '/dashboard' : '/sales/new'));

// ---------------------------------------------------------------- dashboard
app.get('/dashboard', auth('admin', 'manager'), wrap(async (req, res) => {
  const { from, to } = getRange(req);
  const today = toDate(todayStr());
  const weekStart = addDays(today, -((today.getUTCDay() + 6) % 7));        // Monday
  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const m = { $match: inRange(from, to) };

  const [rToday, rWeek, rMonth, rRange, transactions, trend, top, cats] = await Promise.all([
    revenue(iso(today), iso(today)), revenue(iso(weekStart), iso(today)), revenue(iso(monthStart), iso(today)),
    revenue(from, to), Sale.countDocuments(inRange(from, to)),
    Sale.aggregate([m, { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$saleDate' } }, revenue: { $sum: '$total' } } }, { $sort: { _id: 1 } }]),
    Sale.aggregate([m, { $unwind: '$items' }, { $group: { _id: '$items.name', category: { $first: '$items.category' }, units: { $sum: '$items.quantity' }, revenue: { $sum: '$items.lineTotal' } } }, { $sort: { units: -1 } }, { $limit: 10 }]),
    Sale.aggregate([m, { $unwind: '$items' }, { $group: { _id: '$items.category', units: { $sum: '$items.quantity' }, revenue: { $sum: '$items.lineTotal' } } }, { $sort: { revenue: -1 } }])
  ]);
  res.render('dashboard', { from, to, kpis: { today: rToday, week: rWeek, month: rMonth, range: rRange, transactions }, trend, top, cats });
}));

// ---------------------------------------------------------------- products
const listProducts = () => Product.find().sort({ category: 1, name: 1 }).lean();
app.get('/products', auth('admin', 'manager'), wrap(async (req, res) =>
  res.render('products', { products: await listProducts(), edit: null })));
app.get('/products/:id/edit', auth('admin', 'manager'), wrap(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.redirect('/products');
  res.render('products', { products: await listProducts(), edit: await Product.findById(req.params.id).lean() });
}));
app.post('/products/save', auth('admin', 'manager'), wrap(async (req, res) => {
  const { id, name, category } = req.body;
  const unitPrice = Number(req.body.unitPrice);
  if (!name?.trim() || !category?.trim() || !(unitPrice >= 0)) {
    flash(req, 'error', 'Enter a name, a category and a valid price (0 or more).');
    return res.redirect('/products');
  }
  try {
    if (id) await Product.findByIdAndUpdate(id, { name, category, unitPrice }, { runValidators: true });
    else await Product.create({ name, category, unitPrice });
    flash(req, 'ok', 'Product saved.');
  } catch (e) {
    if (e.code === 11000) flash(req, 'error', 'A product with that name already exists.');
    else throw e;
  }
  res.redirect('/products');
}));
app.post('/products/:id/delete', auth('admin'), wrap(async (req, res) => {
  if (await Sale.exists({ 'items.product': req.params.id })) flash(req, 'error', 'This product has sales records and cannot be deleted.');
  else { await Product.findByIdAndDelete(req.params.id); flash(req, 'ok', 'Product deleted.'); }
  res.redirect('/products');
}));

// ---------------------------------------------------------------- sales
app.get('/sales/new', auth(), wrap(async (req, res) => {
  const products = (await listProducts()).map(p => ({ id: p._id, name: p.name, price: p.unitPrice }));
  res.render('sale_new', { products, today: todayStr() });
}));
app.post('/sales/new', auth(), wrap(async (req, res) => {
  const ids = [].concat(req.body.product_id || []);
  const qtys = [].concat(req.body.quantity || []);
  let date = todayStr();
  if (['admin', 'manager'].includes(req.session.user.role)) date = validISO(req.body.sale_date) || date;

  const wanted = [];
  for (let i = 0; i < ids.length; i++) {
    if (!ids[i] && !qtys[i]) continue;
    const q = Number(qtys[i]);
    if (!mongoose.isValidObjectId(ids[i]) || !Number.isInteger(q) || q <= 0) {
      flash(req, 'error', 'Every line needs a product and a whole-number quantity above 0.');
      return res.redirect('/sales/new');
    }
    wanted.push({ id: ids[i], q });
  }
  if (!wanted.length) { flash(req, 'error', 'Add at least one product.'); return res.redirect('/sales/new'); }

  const found = await Product.find({ _id: { $in: wanted.map(w => w.id) } }).lean();
  const byId = new Map(found.map(p => [p._id.toString(), p]));
  const items = [];
  for (const w of wanted) {
    const p = byId.get(w.id);
    if (!p) { flash(req, 'error', 'A selected product no longer exists.'); return res.redirect('/sales/new'); }
    items.push({ product: p._id, name: p.name, category: p.category, quantity: w.q, unitPrice: p.unitPrice, lineTotal: w.q * p.unitPrice });
  }
  const total = items.reduce((s, i) => s + i.lineTotal, 0);
  await Sale.create({ saleDate: toDate(date), user: req.session.user.id, source: 'entry', items, total });
  flash(req, 'ok', `Sale recorded: ${Math.round(total).toLocaleString('en-US')} RWF.`);
  res.redirect('/sales/new');
}));

app.get('/sales', auth('admin', 'manager'), wrap(async (req, res) => {
  const sales = await Sale.find().sort({ saleDate: -1, _id: -1 }).limit(100).populate('user', 'username').lean();
  res.render('sales', { sales, iso });
}));

// ---------------------------------------------------------------- CSV import
app.get('/import', auth('admin', 'manager'), (req, res) => res.render('import', { result: null }));
app.post('/import', auth('admin', 'manager'), upload.single('file'), wrap(async (req, res) => {
  if (!req.file || !req.file.originalname.toLowerCase().endsWith('.csv')) {
    flash(req, 'error', 'Please choose a .csv file.'); return res.redirect('/import');
  }
  let rows;
  try {
    rows = parse(req.file.buffer, { columns: h => h.map(x => x.trim().toLowerCase()), skip_empty_lines: true, bom: true, trim: true });
  } catch { flash(req, 'error', 'That file could not be read as CSV.'); return res.redirect('/import'); }
  const cols = rows.length ? Object.keys(rows[0]) : [];
  if (!['date', 'product', 'quantity'].every(c => cols.includes(c))) {
    flash(req, 'error', 'CSV must have the columns: date, product, quantity (unit_price optional).'); return res.redirect('/import');
  }
  const prods = new Map((await Product.find().lean()).map(p => [p.name.toLowerCase(), p]));
  const docs = [], errors = [];
  rows.forEach((r, i) => {
    const n = i + 2;
    const d = validISO(r.date), q = Number(r.quantity), p = prods.get((r.product || '').toLowerCase());
    const price = r.unit_price ? Number(r.unit_price) : p?.unitPrice;
    if (!d) return errors.push(`Row ${n}: invalid date (use YYYY-MM-DD)`);
    if (!p) return errors.push(`Row ${n}: unknown product '${r.product}'`);
    if (!Number.isInteger(q) || q <= 0) return errors.push(`Row ${n}: quantity must be a whole number above 0`);
    if (!(price >= 0)) return errors.push(`Row ${n}: invalid price`);
    docs.push({ saleDate: toDate(d), user: req.session.user.id, source: 'import', total: q * price,
      items: [{ product: p._id, name: p.name, category: p.category, quantity: q, unitPrice: price, lineTotal: q * price }] });
  });
  if (docs.length) await Sale.insertMany(docs);
  res.render('import', { result: { imported: docs.length, errorCount: errors.length, errors: errors.slice(0, 25) } });
}));

// ---------------------------------------------------------------- reports
const PERIODS = { daily: '%Y-%m-%d', weekly: '%G-W%V', monthly: '%Y-%m' };   // weekly = ISO weeks (Monday start)
app.get('/reports', auth('admin', 'manager'), wrap(async (req, res) => {
  const period = PERIODS[req.query.period] ? req.query.period : 'daily';
  const { from, to } = getRange(req);
  const rows = await Sale.aggregate([
    { $match: inRange(from, to) },
    { $group: { _id: { $dateToString: { format: PERIODS[period], date: '$saleDate' } },
        transactions: { $sum: 1 }, units: { $sum: { $sum: '$items.quantity' } }, revenue: { $sum: '$total' } } },
    { $sort: { _id: 1 } }
  ]);
  if (req.query.export === '1') {
    const csv = [`${period},transactions,units_sold,revenue_rwf`, ...rows.map(r => `${r._id},${r.transactions},${r.units},${r.revenue}`)].join('\n');
    res.set({ 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename=${period}_sales_report.csv` });
    return res.send(csv);
  }
  res.render('reports', { rows, period, from, to, total: rows.reduce((s, r) => s + r.revenue, 0) });
}));

// ---------------------------------------------------------------- users (admin only)
const ROLES = ['admin', 'manager', 'cashier'];
const listUsers = () => User.find().sort({ username: 1 }).lean();
const isLastAdmin = async u => u.role === 'admin' && (await User.countDocuments({ role: 'admin' })) <= 1;

app.get('/users', auth('admin'), wrap(async (req, res) =>
  res.render('users', { users: await listUsers(), edit: null })));

app.get('/users/:id/edit', auth('admin'), wrap(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.redirect('/users');
  res.render('users', { users: await listUsers(), edit: await User.findById(req.params.id).lean() });
}));

app.post('/users', auth('admin'), wrap(async (req, res) => {
  const { username, password, role } = req.body;
  if (!username?.trim() || (password || '').length < 6 || !ROLES.includes(role)) {
    flash(req, 'error', 'Username, role and a password of at least 6 characters are required.');
  } else {
    try { await User.create({ username, role, passwordHash: await bcrypt.hash(password, 10) }); flash(req, 'ok', 'User created.'); }
    catch (e) { if (e.code === 11000) flash(req, 'error', 'That username already exists.'); else throw e; }
  }
  res.redirect('/users');
}));

app.post('/users/:id/update', auth('admin'), wrap(async (req, res) => {
  const { username, password, role } = req.body;
  const u = mongoose.isValidObjectId(req.params.id) ? await User.findById(req.params.id) : null;
  if (!u) { flash(req, 'error', 'User not found.'); return res.redirect('/users'); }
  const back = `/users/${u._id}/edit`;
  const isSelf = u._id.toString() === req.session.user.id;

  if (!username?.trim() || !ROLES.includes(role) || (password && password.length < 6)) {
    flash(req, 'error', 'Enter a username, a role, and (if changing it) a password of at least 6 characters.');
    return res.redirect(back);
  }
  if (isSelf && role !== u.role) { flash(req, 'error', 'You cannot change your own role.'); return res.redirect(back); }
  if (role !== 'admin' && await isLastAdmin(u)) { flash(req, 'error', 'There must always be at least one admin.'); return res.redirect(back); }

  u.username = username.trim();
  u.role = role;
  if (password) u.passwordHash = await bcrypt.hash(password, 10);
  try { await u.save(); }
  catch (e) { if (e.code === 11000) { flash(req, 'error', 'That username already exists.'); return res.redirect(back); } throw e; }
  flash(req, 'ok', 'User updated.');
  res.redirect('/users');
}));

app.post('/users/:id/delete', auth('admin'), wrap(async (req, res) => {
  const u = mongoose.isValidObjectId(req.params.id) ? await User.findById(req.params.id) : null;
  if (!u) flash(req, 'error', 'User not found.');
  else if (u._id.toString() === req.session.user.id) flash(req, 'error', 'You cannot delete your own account.');
  else if (await isLastAdmin(u)) flash(req, 'error', 'There must always be at least one admin.');
  else { await u.deleteOne(); flash(req, 'ok', `User "${u.username}" deleted. Their past sales records are kept.`); }
  res.redirect('/users');
}));

app.use((err, req, res, _next) => { console.error(err); res.status(500).send('Something went wrong: ' + err.message); });

// ---------------------------------------------------------------- auto-open browser
// Opens Chrome if installed, otherwise Microsoft Edge, otherwise the default browser.
// Turn off by adding AUTO_OPEN=false to the .env file.
function openBrowser(url) {
  if (process.env.AUTO_OPEN === 'false') return;
  if (process.platform !== 'win32') return;
  const env = process.env;
  const chrome = [
    `${env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`,
    `${env['PROGRAMFILES(X86)']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`
  ].find(p => fs.existsSync(p));
  const edge = [
    `${env['PROGRAMFILES(X86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${env.PROGRAMFILES}\\Microsoft\\Edge\\Application\\msedge.exe`
  ].find(p => fs.existsSync(p));
  const browser = chrome || edge;
  exec(browser ? `start "" "${browser}" ${url}` : `start "" ${url}`);
}

// ---------------------------------------------------------------- start
const PORT = process.env.PORT || 3000;
mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/sawa_bi')
  .then(async () => {
    if (!(await User.exists({}))) {
      await User.create({ username: 'admin', role: 'admin', passwordHash: await bcrypt.hash('admin123', 10) });
      console.log('Created default admin user: admin / admin123 (change it!)');
    }
    app.listen(PORT, () => {
      const url = `http://localhost:${PORT}`;
      console.log(`Sawa City System running on ${url}`);
      openBrowser(url);
    });
  })
  .catch(e => { console.error('Could not connect to MongoDB. Is it running?\n', e.message); process.exit(1); });
