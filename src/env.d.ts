interface ImportMetaEnv {
  /** Web3Forms access key for the advertiser form (public by design). */
  readonly PUBLIC_WEB3FORMS_KEY?: string;
  /** Optional override of the GitHub Raw URL of live_status.json (src/lib/liveStatus.ts). */
  readonly PUBLIC_LIVE_STATUS_URL?: string;
  /** Optional geo endpoint for src/lib/geoCountry.ts ({"country":"PL"}); unset on the static site → no request. */
  readonly PUBLIC_GEO_API?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
