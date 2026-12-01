import { existsSync, readFileSync } from "node:fs";

const NODE_ENV = process.env.NODE_ENV || "development";
const isProduction = NODE_ENV === "production";

loadEnvFile(isProduction ? ".env.production" : ".env");

const requiredAlways = ["DATABASE_URL", "JWT_SECRET"];
const requiredProduction = [
  "APP_URL",
  "CABINET_BRAND_NAME",
  "HEALTHCHECK_TOKEN",
  "EMAIL_VERIFICATION_WEBHOOK_URL",
  "REMNAWAVE_BASE_URL",
  "REMNAWAVE_TOKEN",
  "LEGAL_OPERATOR_NAME",
  "LEGAL_OPERATOR_TAX_ID",
  "SUPERUSER_EMAIL",
];

const optionalPairs = [
  ["TELEGRAM_CLIENT_ID", "TELEGRAM_CLIENT_SECRET"],
  ["YANDEX_CLIENT_ID", "YANDEX_CLIENT_SECRET"],
  ["EMAIL_VERIFICATION_WEBHOOK_URL", "EMAIL_VERIFICATION_WEBHOOK_SECRET"],
  ["RESEND_API_KEY", "EMAIL_FROM"],
];

const optionalBooleans = [
  "TRUSTED_PROXY_HEADERS",
  "FEATURE_REFERRALS",
  "FEATURE_SUPPORT",
  "FEATURE_BROADCASTS",
  "FEATURE_NEW_DESIGN",
  "BROADCAST_UPLOAD_ALLOW_UNSIGNED_LEGACY",
  "BONUS_BOX_ENABLED",
  "BONUS_BOX_WEEKLY_ENABLED",
  "BONUS_BOX_ECONOMY_GUARD_ENABLED",
  "BONUS_BOX_PROMO_MERGE_ENABLED",
  "BONUS_BOX_PITY_ENABLED",
  "BONUS_BOX_SHOW_BEST_RECENT_OPENING",
  "TELEGRAM_MINIAPP_AUTO_MERGE_TECHNICAL",
  "TELEGRAM_STARS_ENABLED",
  "TELEGRAM_BOT_CARD_ENABLED",
  "TELEGRAM_BOT_SBP_ENABLED",
  "TELEGRAM_MINIAPP_CARD_ENABLED",
  "TELEGRAM_MINIAPP_SBP_ENABLED",
  "WATCH_ENABLED",
  "YOOKASSA_ENABLED",
  "PAYANYWAY_ENABLED",
  "PAYANYWAY_TEST_MODE",
  "PLATEGA_ENABLED",
  "PROMO_EXPIRY_REMINDERS_ENABLED",
];

const optionalNonNegativeIntegers = [
  "AUDIT_LOG_RETENTION_DAYS",
  "NOTIFICATION_LOG_RETENTION_DAYS",
  "SYNC_EVENT_RETENTION_DAYS",
  "BROADCAST_DELIVERY_RETENTION_DAYS",
  "USER_NOTIFICATION_RETENTION_DAYS",
  "SUPPORT_TICKET_RETENTION_DAYS",
  "EXPIRED_TOKEN_RETENTION_DAYS",
  "RETENTION_DELETE_BATCH_SIZE",
  "BONUS_BOX_RUB_PER_ATTEMPT",
  "BONUS_BOX_MIN_ATTEMPTS_PER_PAYMENT",
  "BONUS_BOX_MAX_ATTEMPTS_PER_PAYMENT",
  "BONUS_BOX_ATTEMPT_TTL_DAYS",
  "BONUS_BOX_WEEKLY_DAY",
  "BONUS_BOX_WEEKLY_ATTEMPTS",
  "BONUS_BOX_WEEKLY_MAX_BALANCE",
  "BONUS_BOX_REFERRER_ATTEMPTS",
  "BONUS_BOX_REFERRED_ATTEMPTS",
  "BONUS_BOX_RARE_COOLDOWN_OPENINGS",
  "BONUS_BOX_EPIC_COOLDOWN_OPENINGS",
  "BONUS_BOX_LEGENDARY_COOLDOWN_OPENINGS",
  "BONUS_BOX_EPIC_MIN_OPENINGS",
  "BONUS_BOX_LEGENDARY_MIN_OPENINGS",
  "BONUS_BOX_ACTIVE_PROMO_REWARDS_LIMIT",
  "REFERRAL_BONUS_DAYS",
  "BROADCAST_WORKER_INTERVAL_SECONDS",
  "VPN_CONNECTION_SYNC_INTERVAL_SECONDS",
  "BROADCAST_WORKER_BATCH_SIZE",
  "BROADCAST_WORKER_MAX_ATTEMPTS",
  "PROVISIONING_RETRY_BATCH_SIZE",
];

const optionalPositiveIntegers = [
  "BONUS_BOX_PROMO_EXPIRES_IN_DAYS",
  "BONUS_BOX_PROMO_MERGE_COEFFICIENT",
  "BONUS_BOX_PROMO_MERGE_CAP_PERCENT",
  "BONUS_BOX_PITY_OPENINGS",
  "RETENTION_CLEANUP_INTERVAL_SECONDS",
  "REMNASHOP_SYNC_RETRY_BATCH_SIZE",
  "PAYMENT_WORKER_HEARTBEAT_MAX_AGE_SECONDS",
  "WATCH_INTERVAL_SECONDS",
  "WATCH_TIMEOUT_MS",
  "WATCH_PROBE_ATTEMPTS",
  "WATCH_ALERT_FAILURE_THRESHOLD",
  "WATCH_ALERT_RECOVERY_THRESHOLD",
  "WATCH_FAILURE_THRESHOLD",
  "WATCH_RECOVERY_THRESHOLD",
  "WATCH_RETENTION_DAYS",
  "NODE_PROVISIONING_WORKER_INTERVAL_SECONDS",
  "NODE_PROVISIONING_WORKER_HEARTBEAT_MAX_AGE_SECONDS",
  "NODE_PROVISIONING_CREDENTIALS_TTL_HOURS",
  "NODE_PROVISIONING_DNS_TIMEOUT_SECONDS",
  "NODE_PROVISIONING_CONNECT_TIMEOUT_SECONDS",
  "NODE_PROVISIONING_ANSIBLE_TIMEOUT_SECONDS",
];

const optionalSampleRates = [
  "SENTRY_TRACES_SAMPLE_RATE",
  "NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE",
  "NEXT_PUBLIC_SENTRY_REPLAYS_SESSION_SAMPLE_RATE",
  "NEXT_PUBLIC_SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE",
];

const errors = [];
const warnings = [];
const provisioningEnabled = value("COMPOSE_PROFILES")
  .split(",")
  .map((profile) => profile.trim())
  .includes("provisioning");

for (const key of requiredAlways) {
  if (!value(key)) errors.push(`${key} is required`);
}

if (isProduction) {
  for (const key of requiredProduction) {
    if (!value(key)) errors.push(`${key} is required in production`);
  }

  if (/(ВСТАВЬ|CHANGE_ME)/i.test(value("CABINET_BRAND_NAME"))) {
    errors.push("CABINET_BRAND_NAME must contain the real service name");
  }
  if (/(ВСТАВЬ|CHANGE_ME|Оператор сервиса|example\.com)/i.test(value("LEGAL_OPERATOR_NAME"))) {
    errors.push("LEGAL_OPERATOR_NAME must contain the real operator name");
  }
  if (!/^\d{10}(\d{2})?$/.test(value("LEGAL_OPERATOR_TAX_ID"))) {
    errors.push("LEGAL_OPERATOR_TAX_ID must contain a 10 or 12 digit INN");
  }
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/.test(value("SUPERUSER_EMAIL"))) {
    errors.push("SUPERUSER_EMAIL must be a valid main administrator email");
  }
}

if (value("JWT_SECRET") && value("JWT_SECRET").length < 32) {
  errors.push("JWT_SECRET must be at least 32 characters");
}

if (value("NODE_PROVISIONING_ENCRYPTION_KEY") && value("NODE_PROVISIONING_ENCRYPTION_KEY").length < 32) {
  errors.push("NODE_PROVISIONING_ENCRYPTION_KEY must be at least 32 characters");
}

if (Boolean(value("NODE_PROVISIONING_BASE_DOMAIN")) !== Boolean(value("NODE_PROVISIONING_ENCRYPTION_KEY"))) {
  warnings.push(
    "NODE_PROVISIONING_BASE_DOMAIN and NODE_PROVISIONING_ENCRYPTION_KEY should be configured together",
  );
}

if (
  value("NODE_PROVISIONING_BASE_DOMAIN") &&
  !/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(value("NODE_PROVISIONING_BASE_DOMAIN"))
) {
  errors.push("NODE_PROVISIONING_BASE_DOMAIN must be a valid base domain");
}

if (provisioningEnabled) {
  const requiredProvisioning = [
    "TIMEWEB_API_TOKEN",
    "NODE_PROVISIONING_BASE_DOMAIN",
    "NODE_PROVISIONING_ENCRYPTION_KEY",
    "NODE_PROVISIONING_REMNANODE_IMAGE",
  ];
  for (const key of requiredProvisioning) {
    if (!value(key)) errors.push(`${key} is required when provisioning profile is enabled`);
  }
  for (const key of ["TIMEWEB_API_TOKEN", "REMNAWAVE_TOKEN"]) {
    if (value(key) && !isSafeEnvToken(value(key))) {
      errors.push(`${key} contains unsupported characters`);
    }
  }
  const countryCode = value("NODE_PROVISIONING_COUNTRY_CODE").toUpperCase();
  if (countryCode && countryCode !== "AUTO" && !/^[A-Z]{2}$/.test(countryCode)) {
    errors.push("NODE_PROVISIONING_COUNTRY_CODE must be AUTO or a two-letter ISO country code");
  }
  const nodeImage = value("NODE_PROVISIONING_REMNANODE_IMAGE");
  if (
    nodeImage &&
    !nodeImage.includes("@sha256:") && !/^.+:[^/:]+$/.test(nodeImage)
  ) {
    errors.push("NODE_PROVISIONING_REMNANODE_IMAGE must use an image tag or digest");
  }
}

if (value("BONUS_BOX_RISK_SALT") && value("BONUS_BOX_RISK_SALT").length < 32) {
  errors.push("BONUS_BOX_RISK_SALT must be at least 32 characters");
}

checkPublicUrl("APP_URL");
checkPublicUrl("NEXTAUTH_URL", { optional: true });
checkPublicUrl("REMNAWAVE_BASE_URL");
checkPublicUrl("YOOKASSA_WEBHOOK_URL", { optional: true, pathPrefix: "/api/webhook/yookassa" });
checkPublicUrl("PLATEGA_WEBHOOK_URL", { optional: true, pathPrefix: "/api/webhook/platega" });
checkAllowedOrigins();

if (
  isProduction &&
  value("EMAIL_VERIFICATION_WEBHOOK_URL").includes("/api/email/resend")
) {
  if (!value("EMAIL_VERIFICATION_WEBHOOK_SECRET")) {
    errors.push(
      "EMAIL_VERIFICATION_WEBHOOK_SECRET is required for built-in Resend webhook",
    );
  }
  if (!value("RESEND_API_KEY"))
    errors.push("RESEND_API_KEY is required for built-in Resend webhook");
  if (!value("EMAIL_FROM"))
    errors.push("EMAIL_FROM is required for built-in Resend webhook");
}

if (isProduction && value("REMNASHOP_DATABASE_SSL") === "no-verify") {
  warnings.push("REMNASHOP_DATABASE_SSL=no-verify disables TLS verification");
}

if (Boolean(value("REMNASHOP_DATABASE_URL")) !== Boolean(value("REMNASHOP_API_URL"))) {
  warnings.push(
    "REMNASHOP_DATABASE_URL and REMNASHOP_API_URL should be configured together for full integration",
  );
}

if (value("REMNASHOP_DATABASE_URL") && !value("REMNASHOP_WEBHOOK_SECRET")) {
  warnings.push(
    "REMNASHOP_WEBHOOK_SECRET is not configured; integration will use periodic polling only",
  );
}

if (
  value("REMNASHOP_DATABASE_URL") &&
  (!value("REMNASHOP_CRYPT_KEY") || !value("REMNASHOP_REDIS_URL"))
) {
  warnings.push(
    "Remnashop password reset synchronization is disabled; configure REMNASHOP_CRYPT_KEY and REMNASHOP_REDIS_URL",
  );
}

if (value("REMNASHOP_WEBHOOK_SECRET") && value("REMNASHOP_WEBHOOK_SECRET").length < 32) {
  errors.push("REMNASHOP_WEBHOOK_SECRET must be at least 32 characters");
}

if (value("REMNASHOP_BOT_API_SECRET")) {
  if (value("REMNASHOP_BOT_API_SECRET").length < 32) {
    errors.push("REMNASHOP_BOT_API_SECRET must be at least 32 characters");
  }
  if (!value("REMNASHOP_DATABASE_URL") || !value("TELEGRAM_BOT_USERNAME")) {
    errors.push("Bot checkout requires REMNASHOP_DATABASE_URL and TELEGRAM_BOT_USERNAME");
  }
}

if (isProduction && value("DATABASE_URL")) {
  try {
    const databaseUrl = new URL(value("DATABASE_URL"));
    const hasPoolOptions =
      databaseUrl.searchParams.has("connection_limit") ||
      databaseUrl.searchParams.has("pool_timeout") ||
      databaseUrl.searchParams.get("pgbouncer") === "true";
    if (!hasPoolOptions) {
      warnings.push("DATABASE_URL should set connection_limit/pool_timeout or use pgbouncer=true in production");
    }
  } catch {
    errors.push("DATABASE_URL must be a valid URL");
  }
}

for (const [left, right] of optionalPairs) {
  if (Boolean(value(left)) !== Boolean(value(right))) {
    warnings.push(`${left} and ${right} should be configured together`);
  }
}

if (value("TELEGRAM_NOTIFY_CHAT_ID") && !value("TELEGRAM_BOT_TOKEN")) {
  warnings.push("TELEGRAM_BOT_TOKEN is required for Telegram deploy notifications");
}

if (value("ADMIN_TELEGRAM_CHAT_ID") && !value("TELEGRAM_BOT_TOKEN")) {
  warnings.push("TELEGRAM_BOT_TOKEN is required for admin business notifications");
}

if (value("ADMIN_TELEGRAM_CHAT_ID") && !/^-?\d+$/.test(value("ADMIN_TELEGRAM_CHAT_ID"))) {
  errors.push("ADMIN_TELEGRAM_CHAT_ID must be a numeric Telegram chat ID");
}

if (value("WATCH_TELEGRAM_CHAT_ID") && !value("TELEGRAM_BOT_TOKEN")) {
  warnings.push("TELEGRAM_BOT_TOKEN is required for Watch Telegram alerts");
}

if (value("FIREBASE_SERVICE_ACCOUNT_BASE64")) {
  try {
    const account = JSON.parse(Buffer.from(value("FIREBASE_SERVICE_ACCOUNT_BASE64"), "base64").toString("utf8"));
    if (!account.project_id || !account.client_email || !account.private_key) {
      errors.push("FIREBASE_SERVICE_ACCOUNT_BASE64 must contain project_id, client_email and private_key");
    }
  } catch {
    errors.push("FIREBASE_SERVICE_ACCOUNT_BASE64 must be a base64-encoded Firebase service account JSON");
  }
}

if (["1", "true", "yes", "on"].includes(value("PAYANYWAY_ENABLED").toLowerCase())) {
  if (!value("PAYANYWAY_MNT_ID")) errors.push("PAYANYWAY_MNT_ID is required when PayAnyWay is enabled");
  if (!value("PAYANYWAY_INTEGRITY_CODE")) {
    errors.push("PAYANYWAY_INTEGRITY_CODE is required when PayAnyWay is enabled");
  } else if (value("PAYANYWAY_INTEGRITY_CODE").length < 32 && value("PAYANYWAY_INTEGRITY_CODE") !== "12345") {
    errors.push("PAYANYWAY_INTEGRITY_CODE must be at least 32 characters or the Self.PayAnyWay legacy code");
  } else if (value("PAYANYWAY_INTEGRITY_CODE") === "12345") {
    warnings.push("PAYANYWAY_INTEGRITY_CODE uses the insecure Self.PayAnyWay legacy code; ask provider support to synchronize a new code");
  }
  if (value("PAYANYWAY_MNT_ID") && !/^\d+$/.test(value("PAYANYWAY_MNT_ID"))) {
    errors.push("PAYANYWAY_MNT_ID must contain only digits");
  }
}

if (["1", "true", "yes", "on"].includes(value("PLATEGA_ENABLED").toLowerCase())) {
  if (!value("PLATEGA_MERCHANT_ID")) {
    errors.push("PLATEGA_MERCHANT_ID is required when Platega is enabled");
  }
  if (!value("PLATEGA_SECRET")) {
    errors.push("PLATEGA_SECRET is required when Platega is enabled");
  }
  if (isProduction && !value("PLATEGA_WEBHOOK_URL")) {
    errors.push("PLATEGA_WEBHOOK_URL is required when Platega is enabled in production");
  }
}

if (value("PAYMENT_SETTINGS_ENCRYPTION_KEY") && value("PAYMENT_SETTINGS_ENCRYPTION_KEY").length < 32) {
  errors.push("PAYMENT_SETTINGS_ENCRYPTION_KEY must be at least 32 characters");
}

for (const key of optionalBooleans) {
  if (!value(key)) continue;
  if (!["1", "true", "yes", "on", "0", "false", "no", "off"].includes(value(key).toLowerCase())) {
    errors.push(`${key} must be a boolean`);
  }
}

for (const key of optionalNonNegativeIntegers) {
  if (!value(key)) continue;
  const numeric = Number(value(key));
  if (!Number.isInteger(numeric) || numeric < 0) {
    errors.push(`${key} must be a non-negative integer`);
  }
}

for (const key of optionalPositiveIntegers) {
  if (!value(key)) continue;
  const numeric = Number(value(key));
  if (!Number.isInteger(numeric) || numeric < 1) {
    errors.push(`${key} must be a positive integer`);
  }
}

for (const key of optionalSampleRates) {
  if (!value(key)) continue;
  const numeric = Number(value(key));
  if (!Number.isFinite(numeric) || numeric < 0 || numeric > 1) {
    errors.push(`${key} must be between 0 and 1`);
  }
}

if (value("BONUS_BOX_WEEKLY_DAY")) {
  const weeklyDay = Number(value("BONUS_BOX_WEEKLY_DAY"));
  if (!Number.isInteger(weeklyDay) || weeklyDay < 0 || weeklyDay > 6) {
    errors.push("BONUS_BOX_WEEKLY_DAY must be between 0 and 6");
  }
}

if (value("TELEGRAM_BOT_TOKEN") && value("TELEGRAM_BOT_TOKEN").length < 20) {
  warnings.push("TELEGRAM_BOT_TOKEN looks too short");
}

if (value("BROADCAST_UPLOAD_SIGNING_SECRET") && value("BROADCAST_UPLOAD_SIGNING_SECRET").length < 32) {
  errors.push("BROADCAST_UPLOAD_SIGNING_SECRET must be at least 32 characters");
}

if (isProduction && !value("BROADCAST_UPLOAD_SIGNING_SECRET")) {
  errors.push("BROADCAST_UPLOAD_SIGNING_SECRET is required in production");
}

if (isProduction && value("BROADCAST_UPLOAD_ALLOW_UNSIGNED_LEGACY") !== "false") {
  errors.push("BROADCAST_UPLOAD_ALLOW_UNSIGNED_LEGACY must be false in production");
}

if (isProduction && value("TRUSTED_PROXY_HEADERS").toLowerCase() !== "true") {
  errors.push("TRUSTED_PROXY_HEADERS must be true in production");
}

if (value("TELEGRAM_MINIAPP_ENABLED") === "true") {
  if (!value("TELEGRAM_MINIAPP_BOT_TOKEN")) errors.push("TELEGRAM_MINIAPP_BOT_TOKEN is required");
  if (value("TELEGRAM_MINIAPP_WEBHOOK_SECRET").length < 32) errors.push("TELEGRAM_MINIAPP_WEBHOOK_SECRET must be at least 32 characters");
  if (!/^[A-Za-z0-9_]{5,32}$/.test(value("TELEGRAM_MINIAPP_BOT_USERNAME"))) errors.push("TELEGRAM_MINIAPP_BOT_USERNAME is invalid");
  if (isProduction && !value("APP_URL").startsWith("https://")) errors.push("APP_URL must be HTTPS for Mini App");
}
if (value("TELEGRAM_STARS_ENABLED") === "true") {
  if (value("TELEGRAM_MINIAPP_ENABLED") !== "true") errors.push("Telegram Stars require the Mini App");
  const rate = Number(value("TELEGRAM_STARS_KOPECKS_PER_STAR"));
  if (!Number.isSafeInteger(rate) || rate < 1 || rate > 100000) errors.push("TELEGRAM_STARS_KOPECKS_PER_STAR must be 1..100000");
}
if (value("TELEGRAM_LEGACY_WEBHOOK_URL") || value("TELEGRAM_LEGACY_WEBHOOK_SECRET")) {
  if (value("TELEGRAM_MINIAPP_ENABLED") !== "true") errors.push("Legacy webhook bridge requires the Mini App");
  if (value("TELEGRAM_LEGACY_WEBHOOK_SECRET").length < 16) errors.push("TELEGRAM_LEGACY_WEBHOOK_SECRET must be at least 16 characters");
  try {
    const legacyUrl = new URL(value("TELEGRAM_LEGACY_WEBHOOK_URL"));
    if (legacyUrl.protocol !== "https:" || legacyUrl.username || legacyUrl.password || legacyUrl.hash) errors.push("TELEGRAM_LEGACY_WEBHOOK_URL must be a clean HTTPS URL");
  } catch { errors.push("TELEGRAM_LEGACY_WEBHOOK_URL is invalid"); }
}
if (value("TELEGRAM_CHANNEL_REWARDS_ENABLED") === "true") {
  if (value("TELEGRAM_MINIAPP_ENABLED") !== "true") errors.push("Channel rewards require the Mini App");
  if (!/^(?:-100\d+|@[A-Za-z0-9_]{5,32})$/.test(value("TELEGRAM_REWARD_CHANNEL_ID"))) errors.push("TELEGRAM_REWARD_CHANNEL_ID must be a numeric ID or @username");
  if (!/^https:\/\/t\.me\/[a-zA-Z0-9_+/-]+$/.test(value("TELEGRAM_REWARD_CHANNEL_URL"))) errors.push("TELEGRAM_REWARD_CHANNEL_URL is invalid");
  if (value("TELEGRAM_REWARD_CHANNEL_ID").startsWith("@") && value("TELEGRAM_REWARD_CHANNEL_URL").toLowerCase() !== `https://t.me/${value("TELEGRAM_REWARD_CHANNEL_ID").slice(1)}`.toLowerCase()) errors.push("TELEGRAM_REWARD_CHANNEL_URL must match the channel username");
  // TELEGRAM_REWARD_PLAN_ID больше не используется: бонусные дни добавляются к активной подписке участника.
  for (const [name, min, max] of [["TELEGRAM_REWARD_REFERRER_DAYS", 1, 365], ["TELEGRAM_REWARD_REFERRED_DAYS", 0, 365], ["TELEGRAM_REWARD_MAX_PER_REFERRER", 1, 1000]]) {
    const n = Number(value(name));
    if (!Number.isInteger(n) || n < min || n > max) errors.push(`${name} must be ${min}..${max}`);
  }
  if (value("TELEGRAM_REWARD_REFERRER_PROMO_PERCENT")) {
    const n = Number(value("TELEGRAM_REWARD_REFERRER_PROMO_PERCENT"));
    if (!Number.isInteger(n) || n < 1 || n > 99) errors.push("TELEGRAM_REWARD_REFERRER_PROMO_PERCENT must be 1..99");
  }
}

if (errors.length > 0) {
  console.error("Environment check failed:");
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

if (warnings.length > 0) {
  console.warn("Environment check warnings:");
  for (const warning of warnings) console.warn(`- ${warning}`);
}

console.log("Environment check passed");

function value(key) {
  return (process.env[key] || "").trim();
}

function isSafeEnvToken(input) {
  return input.length >= 8 && !/[\s"'\\$]/.test(input);
}

function loadEnvFile(file) {
  if (!existsSync(file)) return;

  const content = readFileSync(file, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const index = trimmed.indexOf("=");
    if (index === -1) continue;

    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (!(key in process.env)) process.env[key] = value;
  }
}

function checkPublicUrl(key, options = {}) {
  const raw = value(key);
  if (!raw) {
    if (!options.optional && isProduction)
      errors.push(`${key} is required in production`);
    return;
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    errors.push(`${key} must be a valid URL`);
    return;
  }

  if (!isProduction) return;

  if (url.protocol !== "https:")
    errors.push(`${key} must use https in production`);
  if (["localhost", "127.0.0.1", "::1"].includes(url.hostname)) {
    errors.push(`${key} must not point to localhost in production`);
  }
  if (options.pathPrefix && !url.pathname.startsWith(options.pathPrefix)) {
    errors.push(`${key} must point to ${options.pathPrefix}`);
  }
}

function checkAllowedOrigins() {
  const origins = value("ALLOWED_ORIGINS")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  for (const origin of origins) {
    let url;
    try {
      url = new URL(origin);
    } catch {
      errors.push(`ALLOWED_ORIGINS contains an invalid URL: ${origin}`);
      continue;
    }

    if (!["http:", "https:"].includes(url.protocol)) {
      errors.push(`ALLOWED_ORIGINS must contain only http/https origins: ${origin}`);
    }
    if (url.username || url.password) {
      errors.push(`ALLOWED_ORIGINS must not contain credentials: ${origin}`);
    }
    if (url.pathname !== "/" || url.search || url.hash) {
      errors.push(`ALLOWED_ORIGINS must contain origins without paths: ${origin}`);
    }
    if (isProduction && url.protocol !== "https:") {
      errors.push(`ALLOWED_ORIGINS must use https in production: ${origin}`);
    }
  }
}
