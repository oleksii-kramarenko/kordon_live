# Fixtures for the global adapters

All files here are **synthetic**: they follow the layout of the real sources (checked 17.12.2026, see
`docs/GLOBAL_DATA_SOURCES_AUDIT.md`) but the values and several crossings are made up for tests. They are never written
to production files.

- `cbp_bwt_sample.xml`, `cbp_bwtnew_sample.json` — U.S. CBP Border Wait Times (XML and JSON).
- `cbsa_bwt_sample.csv` — CBSA Border Wait Times CSV. Column names follow the data dictionary description and still
  need to be checked against the live file (the adapter finds columns by keywords, not by position).
- `ro_traficonline_vt{1,2}_dt{1,2}.html` — Romanian Border Police «Trafic online» marker script (same layout as
  `scripts/fixtures/ro_traficonline_*.html`), with crossings to Moldova, Bulgaria, Serbia and Hungary.
  Coordinates are the marker positions the source itself publishes; the BG/RS/HU markers are synthetic.
