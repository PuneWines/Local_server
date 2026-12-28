const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/ApiResponse');
const ApiError = require('../utils/ApiError');
const reportService = require('../services/reportService');
const stores = require('../config/stores');

const STOCK_BALANCE_COLUMNS = [
  'ItemID',
  'ItemDescription',
  'OpeningQty',
  'QtyIn',
  'QtyOut',
  'ClosingQty',
  'BottlesPerCase',
  'Mls',
  'LiquorTypeID',
  'LiquorType',
  'BrandID',
  'BrandName',
  'SubHeadID',
  'Subhead',
  'PurchaseCaseRate',
  'PurchaseBottleRate',
  'MRPCaseRate',
  'MRPBottleRate',
  'Type1',
  'Type2',
  'Type3',
  'Type4',
  'Type5',
  'Type6',
  'CompanyName',
  'PartyName',
];

const pickColumns = (row) => {
  const picked = {};
  STOCK_BALANCE_COLUMNS.forEach((col) => {
    picked[col] = row[col];
  });
  return picked;
};

const getStockBalance = catchAsync(async (req, res, next) => {
  const { store: storeName, fromDate, toDate, shelfID, reportFor, dateMode } = req.query;

  const store = stores.find((s) => s.name === storeName);
  if (!store) {
    return next(new ApiError(400, `Unknown store "${storeName}". Valid stores: ${stores.map((s) => s.name).join(', ')}`));
  }

  const rows = await reportService.getStockBalance({ store, fromDate, toDate, shelfID, reportFor, dateMode });
  const trimmedRows = rows.map(pickColumns);
  res.status(200).json(new ApiResponse(200, { store: store.name, count: trimmedRows.length, rows: trimmedRows }, 'Stock balance report fetched successfully'));
});

const listStores = catchAsync(async (req, res) => {
  res.status(200).json(new ApiResponse(200, { stores: stores.map((s) => s.name) }, 'Stores fetched successfully'));
});

module.exports = { getStockBalance, listStores };
