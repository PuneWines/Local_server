const Joi = require('joi');
const stores = require('../config/stores');

const stockBalanceQuery = Joi.object({
  store: Joi.string().valid(...stores.map((s) => s.name)).required()
    .messages({ 'any.only': `store must be one of: ${stores.map((s) => s.name).join(', ')}` }),
  fromDate: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required()
    .messages({ 'string.pattern.base': 'fromDate must be in YYYY-MM-DD format' }),
  toDate: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required()
    .messages({ 'string.pattern.base': 'toDate must be in YYYY-MM-DD format' }),
  shelfID: Joi.string().pattern(/^\d+(,\d+)*$/).required()
    .messages({ 'string.pattern.base': 'shelfID must be a comma-separated list of numeric IDs, e.g. "2,4"' }),
  reportFor: Joi.string().valid('0', '1', '2', '3').required(),
  dateMode: Joi.string().valid('Y', 'N').default('Y'),
});

module.exports = { stockBalanceQuery };
