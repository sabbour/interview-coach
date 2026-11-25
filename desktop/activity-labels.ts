const activityQueryLabels = new Set([
  "company interview guidance",
  "public role information",
  "public web sources",
]);

const pageKinds = new Map([
  ["about", "About page"],
  ["career", "Careers page"],
  ["careers", "Careers page"],
  ["company", "Company page"],
  ["culture", "Culture page"],
  ["engineering", "Engineering page"],
  ["interview", "Interview page"],
  ["interviews", "Interview page"],
  ["job", "Jobs page"],
  ["jobs", "Jobs page"],
  ["students", "Student careers page"],
]);

const pageKindLabels = new Set(pageKinds.values());
const multiLabelPublicSuffixes = new Set(["co.uk", "co.in", "com.au"]);

export function activityQueryLabel(targetKind: string): string {
  if (targetKind === "prepare" || targetKind === "prefetch") {
    return "company interview guidance";
  }
  if (targetKind === "setup") return "public role information";
  return "public web sources";
}

export function isSafeActivityQueryLabel(value: unknown): value is string {
  return typeof value === "string" && activityQueryLabels.has(value);
}

function isValidPublicHostname(hostname: string): boolean {
  if (!hostname || hostname.length > 120 || !hostname.includes(".")
    || hostname.includes(":")
    || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(hostname)
    || /(?:^|\.)(?:localhost|local|internal)$/.test(hostname)) {
    return false;
  }
  const labels = hostname.split(".");
  return labels.every((label) =>
    label.length > 0
      && label.length <= 63
      && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)
      && !/^[a-f0-9]{24,}$/i.test(label));
}

function isSafePublicHostname(hostname: string): boolean {
  return isValidPublicHostname(hostname) && parentHostname(hostname) === hostname;
}

function parentHostname(hostname: string): string | null {
  const labels = hostname.split(".");
  if (labels.length < 2) return null;
  const suffix = labels.slice(-2).join(".");
  if (multiLabelPublicSuffixes.has(suffix)) {
    return labels.length >= 3 ? labels.slice(-3).join(".") : null;
  }
  return suffix;
}

export function isSafeActivityPageLabel(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 160) return false;
  if (value === "Public page") return true;
  const [hostname, pageKind, extra] = value.split(" · ");
  return extra === undefined
    && isSafePublicHostname(hostname)
    && (pageKind === undefined || pageKindLabels.has(pageKind));
}

export function activityPageLabel(value: unknown): string {
  if (isSafeActivityPageLabel(value)) return value;
  if (typeof value !== "string" || value.length > 2_048) return "Public page";

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Public page";
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") return "Public page";
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  const parent = parentHostname(hostname);
  if (!isValidPublicHostname(hostname) || !parent) return "Public page";

  const pageKind = url.pathname
    .split("/")
    .filter(Boolean)
    .reverse()
    .map((segment) => {
      try {
        return decodeURIComponent(segment).toLowerCase().replace(/\.html?$/, "");
      } catch {
        return "";
      }
    })
    .map((segment) => pageKinds.get(segment))
    .find((label) => label !== undefined);

  const label = pageKind ? `${parent} · ${pageKind}` : parent;
  return isSafeActivityPageLabel(label) ? label : "Public page";
}
