'use strict';
/**
 * 错误分层：重试策略按类型判断，不靠错误文本猜。
 *   ParamError   —— 参数错误（-210 等），重试无用，直接失败
 *   AuthError    —— token 失效/授权失败，走一次续期后重试
 *   TransportError —— 网络/超时/5xx/429，可重试
 *   GatewayError —— 网关业务错误，按 retryable 标记决定
 *   ConfigError  —— 配置缺失，快速失败
 */

class JztError extends Error {
  constructor(message, meta) {
    super(message);
    this.name = this.constructor.name;
    this.meta = meta || {};
  }
}

class ConfigError extends JztError {}

class ParamError extends JztError {
  constructor(message, meta) {
    super(message, meta);
    this.retryable = false;
  }
}

class AuthError extends JztError {
  constructor(message, meta) {
    super(message, meta);
    this.retryable = false; // 由 client 走 refresh 流程，而不是盲目重试
  }
}

class TransportError extends JztError {
  constructor(message, meta) {
    super(message, meta);
    this.retryable = true;
  }
}

class GatewayError extends JztError {
  constructor(message, meta) {
    super(message, meta);
    this.retryable = !!(meta && meta.retryable);
  }
}

/** 分页越界：不是静默截断，而是显式失败（防止月度累计缺数被吞掉） */
class PaginationOverflowError extends JztError {
  constructor(message, meta) {
    super(message, meta);
    this.retryable = false;
  }
}

module.exports = {
  JztError,
  ConfigError,
  ParamError,
  AuthError,
  TransportError,
  GatewayError,
  PaginationOverflowError
};
