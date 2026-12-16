interface ImportMetaEnv {
  /** Web3Forms access key for the advertiser form (public by design). */
  readonly PUBLIC_WEB3FORMS_KEY?: string;
  /** Optional override of the GitHub Raw URL of live_status.json (src/lib/liveStatus.ts). */
  readonly PUBLIC_LIVE_STATUS_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
