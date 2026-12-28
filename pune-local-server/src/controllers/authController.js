const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/ApiResponse');
const authService = require('../services/authService');
const { jwt: jwtConfig, env } = require('../config/env');

const sendTokenResponse = (res, statusCode, message, user, token) => {
  const cookieOptions = {
    expires: new Date(Date.now() + jwtConfig.cookieExpiresIn * 24 * 60 * 60 * 1000),
    httpOnly: true,
    secure: env === 'production',
    sameSite: 'strict',
  };

  res
    .status(statusCode)
    .cookie('token', token, cookieOptions)
    .json(new ApiResponse(statusCode, { user, token }, message));
};

const register = catchAsync(async (req, res) => {
  const { user, token } = await authService.registerUser(req.body);
  sendTokenResponse(res, 201, 'User registered successfully', user, token);
});

const login = catchAsync(async (req, res) => {
  const { user, token } = await authService.loginUser(req.body);
  sendTokenResponse(res, 200, 'Logged in successfully', user, token);
});

const logout = catchAsync(async (req, res) => {
  res.cookie('token', 'loggedout', {
    expires: new Date(Date.now() + 10 * 1000),
    httpOnly: true,
  });
  res.status(200).json(new ApiResponse(200, null, 'Logged out successfully'));
});

const getMe = catchAsync(async (req, res) => {
  res.status(200).json(new ApiResponse(200, { user: req.user }, 'Current user fetched'));
});

module.exports = { register, login, logout, getMe };
