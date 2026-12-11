const mongoose = require('mongoose');
const { Schema } = mongoose;

const User = mongoose.model('User', new Schema({
  username: { type: String, required: true, unique: true, trim: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['admin', 'manager', 'cashier'], required: true }
}));

const Product = mongoose.model('Product', new Schema({
  name: { type: String, required: true, unique: true, trim: true },
  category: { type: String, required: true, trim: true },
  unitPrice: { type: Number, required: true, min: 0 }
}));

// One document per sale; items are embedded with a snapshot of name/category/price.
const Sale = mongoose.model('Sale', new Schema({
  saleDate: { type: Date, required: true, index: true },
  user: { type: Schema.Types.ObjectId, ref: 'User' },
  source: { type: String, enum: ['entry', 'import', 'sample'], default: 'entry' },
  items: [{
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    name: String,
    category: String,
    quantity: { type: Number, required: true, min: 1, validate: Number.isInteger },
    unitPrice: { type: Number, required: true, min: 0 },
    lineTotal: Number
  }],
  total: { type: Number, required: true }
}));

module.exports = { User, Product, Sale };
