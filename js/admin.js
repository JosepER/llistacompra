/**
 * Entry point of the alpha's admin page (admin.html): add people and give
 * them personal links, review suggested products (translate, tag, publish
 * or merge them), edit shared products and manage tags
 * (docs/ALPHA_BACKEND_PLAN.md, 5.5 and 7.2).
 *
 * Every change goes straight to the API; after it the affected section is
 * loaded again, so the page always shows what the server holds.
 * @module admin
 */

import { ApiError, apiRequest } from "./api.js";
import { confirmDialog } from "./account.js";
import { detectLanguage, isSupportedLanguage, loadTranslations, SUPPORTED_LANGUAGES, translate } from "./i18n.js";
import { applyStaticTranslations, renderLanguageSwitcher } from "./render.js";
import {
  renderCurationStatus,
  renderHouseholdOptions,
  renderMergeOptions,
  renderPeople,
  renderProductEditors,
  renderProposals,
  renderReviewScope,
  renderTags,
  variantsFromText,
} from "./render-admin.js";
import { renderActivity, renderErrors, renderLogTabs, renderVoice } from "./render-logs.js";
import { BUILD_INFO } from "./build-info.js";
import { installErrorReporting } from "./error-report.js";
import { versionText } from "./version.js";

// Types ----------------------------------------------------------------------

/** @typedef {import("./i18n.js").Language} Language */
/** @typedef {import("./render-admin.js").AdminProduct} AdminProduct */
/** @typedef {import("./render-logs.js").LogTab} LogTab */

// DOM ------------------------------------------------------------------------

/**
 * Get an element by id.
 * @template {HTMLElement} T
 * @param {string} id - Element id.
 * @returns {T} The element.
 */
function byId(id) {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`Missing element #${id}`);
  }
  return /** @type {T} */ (element);
}

const dom = {
  admin: byId("admin"),
  denied: byId("admin-denied"),
  uiLanguage: byId("ui-language"),
  personForm: /** @type {HTMLFormElement} */ (byId("person-form")),
  personName: /** @type {HTMLInputElement} */ (byId("person-name")),
  personHousehold: /** @type {HTMLSelectElement} */ (byId("person-household")),
  personLink: byId("person-link"),
  people: byId("people"),
  proposals: byId("proposals"),
  draftAll: /** @type {HTMLButtonElement} */ (byId("draft-all")),
  curationStatus: byId("curation-status"),
  reviewScope: /** @type {HTMLSelectElement} */ (byId("review-scope")),
  reviewRun: /** @type {HTMLButtonElement} */ (byId("review-run")),
  review: byId("review"),
  products: byId("products"),
  productSearch: /** @type {HTMLInputElement} */ (byId("product-search")),
  mergeOptions: /** @type {HTMLDataListElement} */ (byId("public-products")),
  tags: byId("tags"),
  tagForm: /** @type {HTMLFormElement} */ (byId("tag-form")),
  logTabs: byId("log-tabs"),
  logKindField: byId("log-kind-field"),
  logKind: /** @type {HTMLSelectElement} */ (byId("log-kind")),
  logReportedField: byId("log-reported-field"),
  logReported: /** @type {HTMLInputElement} */ (byId("log-reported")),
  logSummary: byId("log-summary"),
  logs: byId("logs"),
  logsMore: /** @type {HTMLButtonElement} */ (byId("logs-more")),
  toast: byId("toast"),
  toastMessage: byId("toast-message"),
};

// State ----------------------------------------------------------------------

/** @type {Record<Language, Record<string, string>>} */
let translations;

/**
 * @type {{ me: any, language: Language, users: any[], review: any, shared: any,
 *   proposals: any[], runs: any, logTab: LogTab, logs: any, logNext: string | null }}
 */
const page = {
  me: null,
  language: "en",
  users: [],
  review: null,
  shared: null,
  proposals: [],
  runs: null,
  logTab: "activity",
  logs: null,
  logNext: null,
};

/**
 * Look up an interface string.
 * @param {string} key - Message id.
 * @param {Record<string, string | number>} [params] - Placeholder values.
 * @returns {string} The text.
 */
function t(key, params) {
  return translate(translations[page.language], key, params);
}

/** @type {number | undefined} */
let toastTimer;

/**
 * Show a short message.
 * @param {string} message - Text.
 * @returns {void}
 */
function showToast(message) {
  window.clearTimeout(toastTimer);
  dom.toastMessage.textContent = message;
  dom.toast.classList.add("visible");
  toastTimer = window.setTimeout(() => dom.toast.classList.remove("visible"), 4000);
}

/**
 * Call the API and show the server's explanation when it refuses.
 * @param {string} method - HTTP method.
 * @param {string} path - Path after `api/v1/`.
 * @param {unknown} [body] - JSON body.
 * @returns {Promise<any | null>} Response body, or null after an error.
 */
async function call(method, path, body) {
  try {
    return (await apiRequest(method, path, body)).body;
  } catch (error) {
    // The admin page shows the server's English message: it is only for
    // the owner, and the message says exactly what to fix.
    showToast(error instanceof ApiError ? error.body?.message ?? error.code : t("errors.generic"));
    return null;
  }
}

// Loading --------------------------------------------------------------------

/**
 * Load and draw the people.
 * @returns {Promise<void>}
 */
async function loadPeople() {
  const body = await call("GET", "admin/users");
  if (!body) return;
  page.users = body.users;
  drawPeople();
}

/**
 * Load and draw the review queue and the shared products.
 * @returns {Promise<void>}
 */
async function loadProducts() {
  const query = encodeURIComponent(dom.productSearch.value.trim());
  const [review, shared] = await Promise.all([
    call("GET", "admin/products?status=suggested"),
    call("GET", `admin/products?status=public&q=${query}`),
  ]);
  if (!review || !shared) return;
  page.review = review;
  page.shared = shared;
  drawProducts();
}

/**
 * Load and draw the catalogue agents' pending proposals and last run.
 * @returns {Promise<void>}
 */
async function loadProposals() {
  const [proposals, runs] = await Promise.all([call("GET", "admin/proposals"), call("GET", "admin/curation/runs")]);
  if (!proposals || !runs) return;
  page.proposals = proposals.proposals;
  page.runs = runs;
  drawProposals();
}

/**
 * Load and draw the tags.
 * @returns {Promise<void>}
 */
async function loadTags() {
  const body = await call("GET", "tags");
  if (body) renderTags(dom.tags, body.tags, page.language);
}

/**
 * Load and draw the chosen log. With `older`, the next page of the
 * activity or voice log is added under what is shown.
 * @param {boolean} [older] - Load the next page.
 * @returns {Promise<void>}
 */
async function loadLogs(older = false) {
  const tab = page.logTab;
  const before = older && page.logNext ? `before=${encodeURIComponent(page.logNext)}` : "";
  /** @type {Record<LogTab, string>} */
  const paths = {
    activity: `admin/logs/activity?${before}&kind=${encodeURIComponent(dom.logKind.value)}`,
    errors: "admin/logs/errors",
    voice: `admin/logs/voice?${before}${dom.logReported.checked ? "&reported=1" : ""}`,
  };
  const body = await call("GET", paths[tab]);
  // The admin may have switched tabs while this loaded.
  if (!body || tab !== page.logTab) return;
  page.logs = older && page.logs ? { ...body, entries: [...page.logs.entries, ...body.entries] } : body;
  page.logNext = body.next ?? null;
  drawLogs(older ? body : null);
}

// Drawing --------------------------------------------------------------------

/**
 * Draw the people section.
 * @returns {void}
 */
function drawPeople() {
  renderPeople(dom.people, page.users, page.me.id, page.language, t);
  renderHouseholdOptions(dom.personHousehold, page.users, t);
}

/**
 * Draw the review queue and shared products. The shared list only shows
 * results of a search, so the page stays short.
 * @returns {void}
 */
function drawProducts() {
  const view = { categories: page.review.categories, tags: page.review.tags, language: page.language, t };
  renderProductEditors(dom.review, { ...view, products: page.review.products, emptyText: t("admin.reviewEmpty") });
  const searching = dom.productSearch.value.trim() !== "";
  renderProductEditors(dom.products, {
    ...view,
    products: searching ? page.shared.products : [],
    emptyText: searching ? t("search.noResults") : "",
  });
  if (!searching) {
    dom.products.replaceChildren();
  }
  renderMergeOptions(dom.mergeOptions, page.shared.products, page.language);
}

/**
 * Draw the proposals. They need the categories and tags, which come with
 * the review queue.
 * @returns {void}
 */
function drawProposals() {
  if (!page.review) return;
  renderReviewScope(dom.reviewScope, page.review.categories, page.language, t);
  renderProposals(dom.proposals, {
    proposals: page.proposals,
    categories: page.review.categories,
    tags: page.review.tags,
    language: page.language,
    t,
  });
  if (page.runs) {
    renderCurationStatus(dom.curationStatus, page.runs.runs[0], page.runs.monthCostUsd, page.language, t);
  }
}

/**
 * Draw the chosen log.
 * @param {any} [olderPage] - Only this page, added under what is shown;
 *   everything is drawn again when left out.
 * @returns {void}
 */
function drawLogs(olderPage = null) {
  renderLogTabs(dom.logTabs, { activity: dom.logKindField, voice: dom.logReportedField }, page.logTab);
  dom.logsMore.hidden = !page.logNext || page.logTab === "errors";
  if (!page.logs) return;
  const options = { language: page.language, t, append: Boolean(olderPage) };
  const shown = olderPage ?? page.logs;
  if (page.logTab === "activity") {
    dom.logSummary.textContent = "";
    renderActivity(dom.logs, shown.entries, options);
  } else if (page.logTab === "errors") {
    dom.logSummary.textContent = t("logs.errorTotal", { count: page.logs.total });
    renderErrors(dom.logs, page.logs.groups, page.language, t);
  } else {
    renderVoice(dom.logSummary, dom.logs, { ...shown, today: page.logs.today, month: page.logs.month, reported: page.logs.reported }, options);
  }
}

/**
 * Draw the whole page in the current language.
 * @returns {void}
 */
function drawAll() {
  document.documentElement.lang = page.language;
  applyStaticTranslations(document, t);
  renderLanguageSwitcher(dom.uiLanguage, page.language);
  drawPeople();
  drawProducts();
  drawProposals();
  drawLogs();
  loadTags();
}

// People actions -------------------------------------------------------------

/**
 * Show a freshly made personal link, ready to copy or send on WhatsApp.
 * @param {string} name - Whose link it is.
 * @param {string} link - The link.
 * @returns {void}
 */
function showPersonalLink(name, link) {
  dom.personLink.hidden = false;
  byId("person-link-title").textContent = t("admin.linkFor", { name });
  byId("person-link-help").textContent = t("admin.linkHelp", { name });
  /** @type {HTMLInputElement} */ (byId("person-link-value")).value = link;
  /** @type {HTMLAnchorElement} */ (byId("person-link-whatsapp")).href =
    `https://wa.me/?text=${encodeURIComponent(t("admin.linkMessage", { link }))}`;
  dom.personLink.scrollIntoView({ block: "nearest" });
}

/**
 * Create a person from the form.
 * @param {SubmitEvent} event - Submit event.
 * @returns {Promise<void>}
 */
async function addPerson(event) {
  event.preventDefault();
  const displayName = dom.personName.value.trim();
  const body = await call("POST", "admin/users", { displayName, householdId: dom.personHousehold.value || null });
  if (!body) return;
  dom.personForm.reset();
  showPersonalLink(displayName, body.link);
  await loadPeople();
}

/**
 * Create the next guest account ("guest{n}") and show its link.
 * @returns {Promise<void>}
 */
async function addGuest() {
  const body = await call("POST", "admin/guests");
  if (!body) return;
  showPersonalLink(body.username, body.link);
  await loadPeople();
}

/**
 * Handle the buttons of the people list.
 * @param {MouseEvent} event - Click event.
 * @returns {Promise<void>}
 */
async function handlePeopleClick(event) {
  const button = /** @type {HTMLElement} */ (event.target).closest("[data-action]");
  if (!(button instanceof HTMLElement)) return;
  const user = page.users.find((candidate) => candidate.id === button.dataset.userId);
  if (!user) return;
  const name = user.displayName;
  if (button.dataset.action === "new-link") {
    if (!(await confirmDialog(t("admin.newLinkConfirm", { name }), t("admin.newLink")))) return;
    const body = await call("POST", `admin/users/${encodeURIComponent(user.id)}/new-link`);
    if (body) showPersonalLink(name, body.link);
  } else if (button.dataset.action === "delete-user") {
    if (!(await confirmDialog(t("admin.deleteUserConfirm", { name }), t("admin.deleteUser")))) return;
    if (await call("DELETE", `admin/users/${encodeURIComponent(user.id)}`)) await loadPeople();
  }
}

// Product actions ------------------------------------------------------------

/**
 * Read a product editor form into the fields `PATCH admin/products` takes.
 * @param {HTMLFormElement} form - Editor.
 * @returns {Record<string, unknown>} Changes.
 */
function readProductForm(form) {
  const data = new FormData(form);
  /** @type {Record<string, string>} */
  const name = {};
  for (const language of SUPPORTED_LANGUAGES) {
    const value = String(data.get(`name-${language}`) ?? "").trim();
    if (value) name[language] = value;
  }
  return {
    name,
    categoryId: data.get("categoryId"),
    tags: data.getAll("tag"),
    starter: data.get("starter") === "on",
    variants: variantsFromText(String(data.get("variants") ?? "")),
  };
}

/**
 * Handle Save, Publish and Merge in a product editor.
 * @param {MouseEvent} event - Click event.
 * @returns {Promise<void>}
 */
async function handleProductClick(event) {
  const button = /** @type {HTMLElement} */ (event.target).closest("[data-action]");
  const form = button?.closest("form[data-product-id]");
  if (!(button instanceof HTMLElement) || !(form instanceof HTMLFormElement)) return;
  const productId = form.dataset.productId ?? "";
  const path = `admin/products/${encodeURIComponent(productId)}`;
  const changes = readProductForm(form);

  if (button.dataset.action === "draft-product") {
    await draft(/** @type {HTMLButtonElement} */ (button), [productId]);
    return;
  }
  if (button.dataset.action === "save-product") {
    if (await call("PATCH", path, changes)) showToast(t("admin.saved"));
  } else if (button.dataset.action === "publish-product") {
    const body = await call("PATCH", path, { ...changes, status: "public" });
    if (body) showToast(t("admin.published", { name: body.product.name[page.language] ?? productId }));
  } else if (button.dataset.action === "merge-product") {
    const typed = String(new FormData(form).get("mergeInto") ?? "");
    // The picker shows "Name (id)"; a bare id works too.
    const intoId = typed.match(/\(([^()]+)\)\s*$/)?.[1] ?? typed.trim();
    if (!intoId) return;
    if (await call("POST", `${path}/merge`, { intoId })) showToast(t("admin.merged", { name: typed }));
  } else {
    return;
  }
  await loadProducts();
}

// Proposals ------------------------------------------------------------------

/**
 * Run a catalogue agent. It takes a few seconds (the review agent up to a
 * minute or two): the button says so meanwhile.
 * @param {HTMLButtonElement} button - The button pressed.
 * @param {string} path - `admin/curation/promote` or `.../review`.
 * @param {Record<string, unknown>} body - What to look at.
 * @param {string} busyKey - Message id shown on the button meanwhile.
 * @returns {Promise<void>}
 */
async function runAgent(button, path, body, busyKey) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = t(busyKey);
  const result = await call("POST", path, body);
  button.disabled = false;
  button.textContent = label;
  if (!result) {
    // A run that failed or timed out may still have stored something.
    await loadProposals();
    return;
  }
  showToast(result.runId ? t("admin.drafted", { count: result.proposals.length }) : t("admin.nothingToDraft"));
  await loadProposals();
  dom.proposals.scrollIntoView({ behavior: "smooth", block: "start" });
}

/**
 * Ask Claude about some suggested products, or every one without a
 * proposal yet.
 * @param {HTMLButtonElement} button - The button pressed.
 * @param {string[]} [productIds] - Products; all waiting when left out.
 * @returns {Promise<void>}
 */
function draft(button, productIds) {
  return runAgent(button, "admin/curation/promote", productIds ? { productIds } : {}, "admin.drafting");
}

/**
 * Handle Approve and Reject on a proposal. A publish is approved with
 * whatever the fields say, so the admin can fix Claude's draft first.
 * @param {MouseEvent} event - Click event.
 * @returns {Promise<void>}
 */
async function handleProposalClick(event) {
  const button = /** @type {HTMLElement} */ (event.target).closest("[data-action]");
  const form = button?.closest("form[data-proposal-id]");
  if (!(button instanceof HTMLButtonElement) || !(form instanceof HTMLFormElement)) return;
  const path = `admin/proposals/${encodeURIComponent(form.dataset.proposalId ?? "")}`;

  button.disabled = true;
  if (button.dataset.action === "approve-proposal") {
    /** @type {Record<string, unknown>} */
    const body = {};
    if (form.dataset.kind === "publish" || form.dataset.kind === "edit") {
      const { name, categoryId, tags, variants } = readProductForm(form);
      body.changes = { name, categoryId, tags, variants };
    } else if (form.dataset.kind === "newCategory" || form.dataset.kind === "newTag") {
      body.changes = { name: readProductForm(form).name };
    }
    if (await call("POST", `${path}/approve`, body)) showToast(t("admin.approved"));
  } else if (button.dataset.action === "reject-proposal") {
    if (await call("POST", `${path}/reject`, {})) showToast(t("admin.rejected"));
  }
  button.disabled = false;
  // Stale or refused proposals change too, so reload in every case.
  await Promise.all([loadProposals(), loadProducts()]);
}

// Tags -----------------------------------------------------------------------

/**
 * Save a tag from the form.
 * @param {SubmitEvent} event - Submit event.
 * @returns {Promise<void>}
 */
async function saveTag(event) {
  event.preventDefault();
  /** @type {Record<string, string>} */
  const name = {};
  for (const language of SUPPORTED_LANGUAGES) {
    const value = /** @type {HTMLInputElement} */ (byId(`tag-name-${language}`)).value.trim();
    if (value) name[language] = value;
  }
  const body = await call("POST", "admin/tags", {
    id: /** @type {HTMLInputElement} */ (byId("tag-id")).value.trim(),
    kind: /** @type {HTMLSelectElement} */ (byId("tag-kind")).value,
    name,
  });
  if (!body) return;
  dom.tagForm.reset();
  showToast(t("admin.saved"));
  await Promise.all([loadTags(), loadProducts()]);
}

// Start-up -------------------------------------------------------------------

/**
 * Check the visitor is the admin, then load and draw everything.
 * @returns {Promise<void>}
 */
async function start() {
  translations = await loadTranslations();
  const languages = navigator.languages?.length ? navigator.languages : [navigator.language];
  page.language = detectLanguage(languages);
  applyStaticTranslations(document, t);
  try {
    page.me = (await apiRequest("GET", "me")).body;
  } catch {
    page.me = null;
  }
  if (page.me?.role !== "admin") {
    dom.denied.hidden = false;
    return;
  }
  installErrorReporting(
    (report) => apiRequest("POST", "logs/client-error", report),
    versionText(BUILD_INFO, location.hostname),
  );
  if (isSupportedLanguage(page.me.prefs?.uiLanguage)) {
    page.language = page.me.prefs.uiLanguage;
  }

  dom.uiLanguage.addEventListener("click", (event) => {
    const language = /** @type {HTMLElement} */ (event.target).closest("[data-language]")?.getAttribute("data-language");
    if (isSupportedLanguage(language)) {
      page.language = language;
      drawAll();
    }
  });
  dom.personForm.addEventListener("submit", addPerson);
  byId("guest-create").addEventListener("click", addGuest);
  dom.people.addEventListener("click", handlePeopleClick);
  dom.review.addEventListener("click", handleProductClick);
  dom.proposals.addEventListener("click", handleProposalClick);
  dom.draftAll.addEventListener("click", () => draft(dom.draftAll));
  dom.reviewRun.addEventListener("click", () =>
    runAgent(dom.reviewRun, "admin/curation/review", { categoryId: dom.reviewScope.value }, "admin.reviewing"),
  );
  dom.products.addEventListener("click", handleProductClick);
  dom.tagForm.addEventListener("submit", saveTag);
  dom.logTabs.addEventListener("click", (event) => {
    const tab = /** @type {HTMLElement} */ (event.target).closest("[data-log-tab]")?.getAttribute("data-log-tab");
    if (tab !== "activity" && tab !== "errors" && tab !== "voice") return;
    page.logTab = tab;
    page.logs = null;
    page.logNext = null;
    dom.logs.replaceChildren();
    dom.logSummary.textContent = "";
    drawLogs();
    loadLogs();
  });
  dom.logKind.addEventListener("change", () => loadLogs());
  dom.logReported.addEventListener("change", () => loadLogs());
  dom.logsMore.addEventListener("click", () => loadLogs(true));
  byId("person-link-copy").addEventListener("click", async () => {
    const input = /** @type {HTMLInputElement} */ (byId("person-link-value"));
    try {
      await navigator.clipboard.writeText(input.value);
      showToast(t("list.copied"));
    } catch {
      input.select();
    }
  });
  /** @type {number | undefined} */
  let searchTimer;
  dom.productSearch.addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(loadProducts, 300);
  });

  await Promise.all([loadPeople(), loadProducts(), loadProposals(), loadLogs()]);
  dom.admin.hidden = false;
  drawAll();
}

start().catch((error) => {
  console.error("[llistacompra] Admin page failed", error);
  dom.denied.hidden = false;
});
