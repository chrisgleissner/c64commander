/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

type BuildVersionInput = {
  env?: Record<string, string | undefined>;
  generatedVersion?: string;
  packageVersion?: string;
};

const TAG_REF_PREFIX = "refs/tags/";

export const normalizeReleaseVersion = (value: string) => value.trim();

const resolveTagRefName = (env: Record<string, string | undefined>) => {
  const ref = env.GITHUB_REF?.trim();
  if (!ref?.startsWith(TAG_REF_PREFIX)) return "";
  return ref.slice(TAG_REF_PREFIX.length);
};

export const resolveBuildTagName = (env: Record<string, string | undefined> = {}) => {
  const refType = env.GITHUB_REF_TYPE?.trim();
  const explicitTagRefName = refType === "tag" ? env.GITHUB_REF_NAME?.trim() || "" : "";
  const fallbackTagRefName = resolveTagRefName(env);
  return explicitTagRefName || fallbackTagRefName;
};

export const hasInjectedBuildVersion = (env: Record<string, string | undefined> = {}) => {
  const explicitVersion = env.VITE_APP_VERSION?.trim() || env.VERSION_NAME?.trim() || env.APP_VERSION?.trim();
  return Boolean(explicitVersion || resolveBuildTagName(env));
};

export const resolveBuildAppVersion = ({
  env = {},
  generatedVersion = "",
  packageVersion = "",
}: BuildVersionInput): string => {
  const explicitVersion = env.VITE_APP_VERSION?.trim() || env.VERSION_NAME?.trim() || env.APP_VERSION?.trim();
  if (explicitVersion) return normalizeReleaseVersion(explicitVersion);

  const tagRefName = resolveBuildTagName(env);
  if (tagRefName) {
    return normalizeReleaseVersion(tagRefName);
  }

  const generated = generatedVersion.trim();
  if (generated) return normalizeReleaseVersion(generated);

  return packageVersion.trim();
};

type BuildTimeInput = {
  env?: Record<string, string | undefined>;
  commitTime?: string;
  now?: () => Date;
};

const toIsoTimestamp = (value: string) => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString();
};

// The build time is baked into the web bundle, so it must not change between two builds of the same
// commit, or the APK cannot be rebuilt byte for byte (reproducible builds). Explicit values
// win; otherwise the commit time stands in, and the wall clock is used only outside a git checkout.
export const resolveReproducibleBuildTime = ({ env = {}, commitTime = "", now = () => new Date() }: BuildTimeInput) => {
  const explicit = env.VITE_BUILD_TIME?.trim();
  if (explicit) return explicit;
  const sourceDateEpoch = env.SOURCE_DATE_EPOCH?.trim();
  if (sourceDateEpoch && /^\d+$/.test(sourceDateEpoch)) {
    return new Date(Number(sourceDateEpoch) * 1000).toISOString();
  }
  const fromCommit = commitTime.trim() ? toIsoTimestamp(commitTime.trim()) : "";
  return fromCommit || now().toISOString();
};
