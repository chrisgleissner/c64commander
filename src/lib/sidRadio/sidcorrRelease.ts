/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Pinned SID Radio similarity bundle (sidcorr-tiny-1) release coordinates.
 *
 * The HVSC 86 similarity export ships as a bundled web asset. The build script
 * `scripts/fetch-sidcorr.mjs` downloads it into a git-ignored path and verifies
 * the checksum. `tests/unit/scripts/fetchSidcorr.test.ts` checks that the build
 * pin agrees with these constants.
 *
 * The neighbour graph is a Vamana (DiskANN) index. Every slot holds an edge,
 * cycles are allowed, and the slot order is descending similarity. Track
 * ordinals belong to this bundle. File identities are MD5 prefixes.
 */

/** GitHub repo hosting the published similarity exports. */
export const SIDCORR_REPO = "chrisgleissner/sidflow-data";

/** Release tag the bundle is pinned to. */
export const SIDCORR_RELEASE_TAG = "1.2.0";

/** Release asset name for the Tiny bundle. */
export const SIDCORR_BUNDLE_ASSET = "sidcorr-hvsc-full-sidcorr-tiny-1.sidcorr";

/** Release asset name for the Tiny manifest. */
export const SIDCORR_MANIFEST_ASSET = "sidcorr-hvsc-full-sidcorr-tiny-1.manifest.json";

/**
 * Committed sha256 of the pinned bundle. A build fails loudly if the fetched
 * asset drifts from this pin (spec §3).
 */
export const SIDCORR_BUNDLE_SHA256 = "568bb529b2ef15223541be81dbbf0090e2b06bf18580e231339dbab66a6541b3";

/**
 * Path under `public/` where the fetched bundle lands. Vite copies `public/`
 * into `dist/`, and Capacitor copies `dist/` into the native asset bundle, so
 * the app fetches it from the web root at runtime (see {@link SIDCORR_BUNDLE_URL}).
 */
export const SIDCORR_BUNDLE_PUBLIC_PATH = "data/sidcorr/hvsc-tiny.sidcorr";

/** Runtime fetch URL for the bundled asset (served from the web root). */
export const SIDCORR_BUNDLE_URL = `/${SIDCORR_BUNDLE_PUBLIC_PATH}`;

/** Schema id of the export format (see sidflow doc/similarity-export-tiny.md). */
export const SIDCORR_SCHEMA_VERSION = "sidcorr-tiny-1";

/** Binary layout version currently produced by the generator (v2). */
export const SIDCORR_BINARY_FORMAT_VERSION = 2;

/**
 * Manifest counts for the pinned release, used by the opt-in `SIDCORR_REAL=1`
 * golden test to assert the parser round-trips the real bundle (spec §7 M0).
 */
export const SIDCORR_EXPECTED = {
  fileCount: 61721,
  trackCount: 88855,
  neighborsPerTrack: 3,
  styleCount: 9,
} as const;

/**
 * `graph_flags` the pinned bundle is expected to carry (header offset 30).
 *
 * `0x0006` sets the two legacy reserved bits. Bit 0 (acyclic) and bit 3
 * (flow successor) are clear. The station walk is bounded and keeps a played set.
 */
export const SIDCORR_EXPECTED_GRAPH_FLAGS = 0x0006;
