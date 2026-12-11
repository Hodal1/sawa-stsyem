// Loads clearly-labelled SAMPLE data for testing only. NOT real Sawa Citi Supermarket data.
require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { User, Product, Sale } = require('./models');

const PRODUCTS = [
  ['Rice 5kg', 'Grains', 7500], ['Maize Flour 2kg', 'Grains', 2200], ['Sugar 1kg', 'Groceries', 1600],
  ['Cooking Oil 1L', 'Groceries', 2800], ['Salt 500g', 'Groceries', 500], ['Milk 1L', 'Dairy', 1000],
  ['Yoghurt 500ml', 'Dairy', 1300], ['Cheese 200g', 'Dairy', 3500], ['Bread Loaf', 'Bakery', 1200],
  ['Mineral Water 1.5L', 'Beverages', 900], ['Soda 500ml', 'Beverages', 700], ['Juice 1L', 'Beverages', 2000],
  ['Bar Soap', 'Household', 800], ['Detergent 1kg', 'Household', 3200], ['Toothpaste', 'Household', 1800],
  ['Tomatoes 1kg', 'Fresh Produce', 1000], ['Bananas 1kg', 'Fresh Produce', 700], ['Onions 1kg', 'Fresh Produce', 900]
];
const rnd = (a, b) => Math.floor(Math.random() * (b - a + 1)) + a;

(async () => {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/sawa_bi');
  for (const [username, pw, role] of [['admin', 'admin123', 'admin'], ['manager', 'manager123', 'manager'], ['cashier', 'cashier123', 'cashier']]) {
    if (!(await User.exists({ username }))) await User.create({ username, role, passwordHash: await bcrypt.hash(pw, 10) });
  }
  for (const [name, category, unitPrice] of PRODUCTS) await Product.updateOne({ name }, { name, category, unitPrice }, { upsert: true });
  const prods = await Product.find().lean();
  const weights = prods.map(() => Math.random() ** 2 + 0.1);
  const pick = () => { let r = Math.random() * weights.reduce((a, b) => a + b), i = 0; while ((r -= weights[i]) > 0 && i < prods.length - 1) i++; return prods[i]; };

  await Sale.deleteMany({ source: 'sample' });
  const today = new Date(new Date().toLocaleDateString('en-CA') + 'T00:00:00Z');
  const docs = [];
  for (let back = 0; back < 90; back++) {
    const day = new Date(today.getTime() - back * 86400000);
    const count = rnd(15, 40) + ([5, 6, 0].includes(day.getUTCDay()) ? 10 : 0);
    for (let s = 0; s < count; s++) {
      const items = Array.from({ length: rnd(1, 5) }, () => {
        const p = pick(), q = rnd(1, 4);
        return { product: p._id, name: p.name, category: p.category, quantity: q, unitPrice: p.unitPrice, lineTotal: q * p.unitPrice };
      });
      docs.push({ saleDate: day, source: 'sample', items, total: items.reduce((a, i) => a + i.lineTotal, 0) });
    }
  }
  await Sale.insertMany(docs);
  console.log(`Sample data loaded (${docs.length} sales). Logins: admin/admin123, manager/manager123, cashier/cashier123`);
  await mongoose.disconnect();
})().catch(e => { console.error(e.message); process.exit(1); });
