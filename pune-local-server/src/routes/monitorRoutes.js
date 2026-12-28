const express = require('express');
const monitorController = require('../controllers/monitorController');
const requireMonitorKey = require('../middlewares/monitorKey');

const router = express.Router();

// Read-only views
router.get('/overview', monitorController.overview);
router.get('/source-health', monitorController.sourceHealth);
router.get('/jobs', monitorController.jobs);
router.get('/scheduler', monitorController.schedulerStatus);
router.get('/jobs/:id', monitorController.job);

// Actions: hit the store SQL Servers / write to Supabase
router.get('/compare', requireMonitorKey, monitorController.compare);
router.post('/resync', requireMonitorKey, monitorController.resync);

module.exports = router;
