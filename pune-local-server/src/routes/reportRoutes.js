const express = require('express');
const reportController = require('../controllers/reportController');
const validateQuery = require('../middlewares/validateQuery');
const reportValidation = require('../validations/reportValidation');

const router = express.Router();

// Open on purpose: meant to be hit directly from a browser address bar.
// Only read-only, pre-vetted stored-procedure calls live behind this route.
router.get('/stock-balance', validateQuery(reportValidation.stockBalanceQuery), reportController.getStockBalance);
router.get('/stores', reportController.listStores);

module.exports = router;
