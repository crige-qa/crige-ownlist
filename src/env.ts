export type Bindings = {
  DB: D1Database;
  /** Set by Crige on every Marketplace install. */
  CRIGE_APP_ID?: string;
  /** Local development only, see crige-signin.ts. */
  DEV_LOCAL_JWKS?: string;
  // Optional defaults. Anything saved on the admin Settings page wins.
  FROM_NAME?: string;
  FROM_EMAIL?: string;
  DOUBLE_OPT_IN?: string;
  SENDER_ADDRESS?: string;
  PRIVACY_URL?: string;
  NOTIFY_EMAIL?: string;
  SHOW_CREDIT?: string;
  FOOTER_TEXT?: string;
  UNSUBSCRIBE_LABEL?: string;
  CONFIRM_SUBJECT?: string;
  CONFIRM_HTML?: string;
};
