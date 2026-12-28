const express = require('express');
const authController = require('../controllers/authController');
const validate = require('../middlewares/validate');
const authValidation = require('../validations/authValidation');
const { protect } = require('../middlewares/auth');

const router = express.Router();

router.post('/register', validate(authValidation.register), authController.register);
router.post('/login', validate(authValidation.login), authController.login);
router.post('/logout', authController.logout);
router.get('/me', protect, authController.getMe);

module.exports = router;
