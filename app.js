import * as Diagnostics from "./diagnostics.js?v=20261218-5.3.0";
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js?v=20261203-4b";

const $ = (id) => document.getElementById(id);
const incomingAuth=new URLSearchParams(location.hash.slice(1));
const incomingType=incomingAuth.get('type');
const passwordCallback=['invite','recovery'].includes(incomingType)&&!!incomingAuth.get('access_token')&&!incomingAuth.has('error');
const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

const workspaces = { ru: "🇷🇺 Россия", kz: "🇰🇿 Казахстан", zoo: "🦖 Зоозавр", by: "🇧🇾 Беларусь" };
let workspace = "ru";
let allowedThemes = null;
let themesReady = false;
let campaigns = [];
const batchSelected = new Set();
let deleteBusy = false;
const rotationSelection = () => campaigns.filter(c => batchSelected.has(c.id) && c.rotation_enabled === true).map(c=>c.id);
let campaignFilter = "all";
let numberFilter = null, numberDraft = new Set();
function campaignSearchText(c){return `${c.campaign_code} ${c.name||""} ${c.category||""} ${c.offer||""}`.toLowerCase().replace(/ё/g,"е");}
function numberMatches(){const q=$("number-filter-search").value.trim().toLowerCase();return campaigns.filter(c=>campaignSearchText(c).includes(q.replace(/ё/g,"е")));}
function drawNumberFilter(){const list=$("number-filter-list");list.replaceChildren();for(const c of numberMatches().sort((a,b)=>String(a.campaign_code).localeCompare(String(b.campaign_code),"ru",{numeric:true}))){const label=document.createElement("label"),check=document.createElement("input");check.type="checkbox";check.checked=numberDraft.has(c.id);check.onchange=()=>{if(check.checked)numberDraft.add(c.id);else numberDraft.delete(c.id);$("number-filter-count").textContent=`Выбрано: ${numberDraft.size}`;};label.append(check,document.createTextNode(`${c.campaign_code}`));list.append(label);}$("number-filter-count").textContent=`Выбрано: ${numberDraft.size}`;}
$("number-filter-open").onclick=()=>{numberDraft=new Set(numberFilter??campaigns.map(c=>c.id));$("number-filter-search").value="";drawNumberFilter();$("number-filter-dialog").showModal();};
$("number-filter-search").oninput=drawNumberFilter;
$("number-filter-all").onclick=()=>{numberMatches().forEach(c=>numberDraft.add(c.id));drawNumberFilter();};
$("number-filter-none").onclick=()=>{numberDraft.clear();drawNumberFilter();};
function updateNumberFilterButton(){const b=$("number-filter-open");b.setAttribute("aria-pressed",String(numberFilter!==null));b.title=numberFilter===null?"Фильтр по номерам":`Фильтр: ${numberFilter.size} кампаний`;}
function applyNumberFilter(value){numberFilter=value;updateNumberFilterButton();$("campaign-list").scrollTop=0;renderCampaigns();}
$("campaign-search").addEventListener("input",()=>{$("campaign-list").scrollTop=0;renderCampaigns();});
$("number-filter-reset").onclick=()=>{applyNumberFilter(null);$("number-filter-dialog").close();};
$("number-filter-apply").onclick=()=>{applyNumberFilter(new Set(numberDraft));$("number-filter-dialog").close();};
function setCampaignFilter(value) {
  campaignFilter = value;
  $("campaign-filter").querySelectorAll("button[data-filter]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.filter === value)));
}
async function switchWorkspace(next) {
  if (rotationBusy || deleteBusy) return toast("Дождитесь окончания операции");
  if (!canUse(next) || next === workspace) return;
  workspace = next;
  numberFilter=null; $("campaign-search").value=""; updateNumberFilterButton();
  clearWorkspaceStats();
  batchSelected.clear();
  setCampaignFilter("all");
  allowedThemes = null; themesReady = false;
  selectedCampaign = null; items = []; emailBanners = []; campaigns = [];
  $("campaign-detail").classList.add("hidden");
  $("empty-selection").classList.remove("hidden");
  
  document.querySelectorAll("[data-workspace]").forEach(b => b.classList.toggle("active", b.dataset.workspace === next));
  $("workspace-heading").textContent = workspaces[next];
  renderCampaigns();
  await loadCampaigns();
}
document.querySelectorAll("[data-workspace]").forEach(b => b.addEventListener("click", () => switchWorkspace(b.dataset.workspace)));

let selectedCampaign = null;
let items = [];
let emailBanners = [];
let activeChannel = "push";
let currentUser = null;

const escapeHtml = (value = "") => String(value).replace(/[&<>"']/g, c => ({
  "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
}[c]));

const themeLabels = {
  "Зима": "❄️ Зима",
  "Новый год": "🎄 Новый год",
  "1 сентября": "🎒 1 сентября",
  "Чёрная пятница": "🖤 Чёрная пятница",
  "Весна": "🌷 Весна",
  "Лето": "☀️ Лето",
  "Осень": "🍂 Осень",
  "Гендерные": "🎀 Гендерные"
};

const themeClasses = {
  "Зима": "theme-winter",
  "Новый год": "theme-new-year",
  "1 сентября": "theme-september",
  "Чёрная пятница": "theme-black-friday",
  "Весна": "theme-spring",
  "Лето": "theme-summer",
  "Осень": "theme-autumn",
  "Гендерные": ""
};

// В БД themes имеет тип text, поэтому приводим и JSON-строки, и массивы к одному формату.
function normalizeThemes(value) {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.filter(Boolean);
    if (typeof parsed === "string" && parsed.trim()) return [parsed.trim()];
  } catch {
    // Поддержка старых одиночных значений, если они были сохранены без JSON.
  }
  return [value.trim()];
}

function getItemThemeClass(themes = []) {
  const selected = normalizeThemes(themes);
  return selected.length ? (themeClasses[selected[0]] || "") : "";
}

function renderThemeTags(themes = []) {
  const selected = normalizeThemes(themes);
  if (!selected.length) return "";
  return `<div class="theme-tags">${selected.map(theme => `<span class="theme-tag ${themeClasses[theme] || ""}">${escapeHtml(themeLabels[theme] || theme)}</span>`).join("")}</div>`;
}

function setSelectedThemes(themes = []) {
  const selected = normalizeThemes(themes);
  document.querySelectorAll('input[name="item-theme"]').forEach(input => {
    input.checked = selected.includes(input.value);
  });
}

function getSelectedThemes() {
  return [...document.querySelectorAll('input[name="item-theme"]:checked')].map(input => input.value);
}

function getThemeFilterValue(channel) {
  const filter = $(channel === "push" ? "push-theme-filter" : "email-theme-filter");
  return filter ? filter.value : "";
}

function filterItemsByTheme(channel, channelItems) {
  const selectedTheme = getThemeFilterValue(channel);
  if (!selectedTheme) return channelItems;
  if (selectedTheme === "__none__") {
    return channelItems.filter(item => normalizeThemes(item.themes).length === 0);
  }
  return channelItems.filter(item => normalizeThemes(item.themes).includes(selectedTheme));
}

function toast(message) {
  $("toast").textContent = message;
  $("toast").classList.add("show");
  setTimeout(() => $("toast").classList.remove("show"), 2400);
}

function setLoggedIn(user) {
  currentUser = user;
  $("login-screen").classList.add("hidden");
  $("app").classList.remove("hidden");
  $("user-email").textContent = user.email || "Пользователь";
}

let passwordMode = 'change';
let recoveryPending = false;
const recoveryLink = new URLSearchParams(location.search).get('reset') === '1';
const passwordDialog = $('password-dialog');
function openPassword(mode) {
  passwordMode=mode;
  $('password-form').reset(); $('pw-message').textContent='';
  $('password-heading').textContent=mode==='forgot'?'Восстановление пароля':mode==='recovery'?'Установите новый пароль':'Изменение пароля';
  for(const [row,input,visible] of [['pw-email-row','pw-email',mode==='forgot'],['pw-current-row','pw-current',mode==='change'],['pw-new-row','pw-new',mode!=='forgot'],['pw-repeat-row','pw-repeat',mode!=='forgot']]) {
    $(row).style.display=visible?'':'none'; $(input).disabled=!visible; $(input).required=visible;
  }
  $('pw-email').value=$('email').value;
  $('pw-submit').textContent=mode==='forgot'?'Отправить ссылку':'Сохранить пароль';
  $('pw-submit').disabled=false; $('pw-cancel').disabled=false;
  if(!passwordDialog.open)passwordDialog.showModal();
}
$('forgot-password').onclick=()=>openPassword('forgot');
$('change-password').onclick=()=>openPassword('change');
async function cancelPassword(){if($('pw-submit').disabled)return;passwordDialog.close();$('password-form').reset();if(passwordMode==='recovery'){await supabase.auth.signOut();location.replace(location.pathname);}}
$('pw-cancel').onclick=cancelPassword;
passwordDialog.addEventListener('cancel',e=>{e.preventDefault();void cancelPassword();});
$('password-form').onsubmit=async e=>{
  e.preventDefault();const mode=passwordMode, msg=$('pw-message');msg.textContent='';
  $('pw-submit').disabled=true;$('pw-cancel').disabled=true;
  try {
    if(mode==='forgot'){
      const redirectTo=new URL(location.pathname,location.origin);redirectTo.searchParams.set('reset','1');
      const {error}=await supabase.auth.resetPasswordForEmail($('pw-email').value.trim(),{redirectTo:redirectTo.href});
      if(error)throw error;
      msg.textContent='Если учётная запись существует, на почту будет отправлена ссылка. Проверьте также папку Спам.';return;
    }
    const password=$('pw-new').value;
    if(password.length<8||password!==$('pw-repeat').value)throw new Error('Пароли должны совпадать и содержать минимум 8 символов.');
    if(mode==='change'){
      const {data:{user},error:ue}=await supabase.auth.getUser();if(ue||!user?.email)throw new Error('Войдите заново.');
      const {error}=await supabase.auth.signInWithPassword({email:user.email,password:$('pw-current').value});if(error)throw new Error('Не удалось подтвердить текущий пароль.');
    }
    const {error}=await supabase.auth.updateUser({password});if(error)throw error;
    $('password-form').reset();passwordDialog.close();
    if(mode==='recovery'){await supabase.auth.signOut();location.replace(location.pathname);return;}
    toast('Пароль успешно изменён');
  }catch(err){msg.textContent=err.message||'Не удалось выполнить операцию.';}
  finally{$('pw-submit').disabled=false;$('pw-cancel').disabled=false;}
};
supabase.auth.onAuthStateChange((event)=>{if(event==='PASSWORD_RECOVERY'){recoveryPending=true;setTimeout(()=>{ $('app').classList.add('hidden');$('login-screen').classList.remove('hidden');openPassword('recovery');},0);}});
async function checkSession() {
  const { data: { session } } = await supabase.auth.getSession();
  if (recoveryPending || recoveryLink || passwordCallback || new URLSearchParams(location.search).has("invite")) {
    if((recoveryPending || (passwordCallback && incomingAuth.get("access_token")===session?.access_token)) && session?.user && !new URLSearchParams(location.hash.slice(1)).has("error")) openPassword("recovery");
    else $("login-error").textContent="Ссылка восстановления недействительна или истекла. Запросите новую.";
    return;
  }
  if (session?.user) {
    await enterHub(session.user);


  }
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-error").textContent = "";
  const { data, error } = await supabase.auth.signInWithPassword({
    email: $("email").value.trim(),
    password: $("password").value
  });
  if (error) {
    $("login-error").textContent = "Не удалось войти. Проверьте email и пароль или обратитесь к администратору.";
    return;
  }
  await enterHub(data.user);


});

$("logout").addEventListener("click", async () => {
  await supabase.auth.signOut();
  location.reload();
});

let statsRequest = 0;
function clearWorkspaceStats() {
  ++statsRequest;
  for (const key of ["campaigns", "push", "email", "banners"]) $("stat-" + key).textContent = "—";
}
async function refreshWorkspaceStats() {
  const request = ++statsRequest, space = workspace;
  try {
    const cs = await supabase.from("campaigns").select("id", {count:"exact"}).eq("workspace",space).range(0,0);
    if (cs.error) throw cs.error;
    // Count via the campaign relationship, without downloading content or hitting row limits.
    const count = async (table, channel) => {
      let q = supabase.from(table).select("id,campaigns!inner(workspace)",{count:"exact",head:true}).eq("campaigns.workspace",space);
      if(channel) q=q.eq("channel",channel);
      const result=await q;
      if(result.error) throw result.error;
      return result.count;
    };
    const results = await Promise.allSettled([count("content_items","push"),count("content_items","email"),count("email_banners")]);
    if(request!==statsRequest || space!==workspace) return;
    $("stat-campaigns").textContent=cs.count ?? "—";
    ["push","email","banners"].forEach((key,i)=>{
      $("stat-"+key).textContent=results[i].status==="fulfilled" ? (results[i].value ?? "—") : "—";
      if(results[i].status==="rejected") console.warn("[CRM] Statistics",key,results[i].reason);
    });
  } catch(error) { if(request===statsRequest && space===workspace){clearWorkspaceStats();console.warn("[CRM] Statistics",error);} }
}
async function loadCampaigns() {
  diagInvalidate();
  const requested = workspace;
  const { data, error } = await supabase.from("campaigns").select("*").eq("workspace", requested).order("campaign_code");
  if (requested !== workspace) return;
  if (error) return toast("Ошибка загрузки кампаний: " + error.message);
  campaigns = data || [];
  void refreshWorkspaceStats();
  await loadThemeSettings(requested);
  if (requested !== workspace) return;
  await loadRotationPreview();
  renderCampaigns();
}

function visibleCampaigns() {
  const query = $("campaign-search").value.trim().toLowerCase().replace(/ё/g,"е");
  const filter = campaignFilter;
  return campaigns.filter(c => (numberFilter===null || numberFilter.has(c.id)) && campaignSearchText(c).includes(query) && (filter === "all" || (filter === "active") === (c.rotation_enabled === true)));
}
function updateBatchSelection() {
  const eligible = visibleCampaigns();
  const ids = new Set(eligible.map(c=>c.id));
  for(const id of batchSelected) if(!ids.has(id)) batchSelected.delete(id);
  const n = batchSelected.size;
  const activeCount = rotationSelection().length;
  $("delete-selected").disabled = rotationBusy || deleteBusy || !n;
  $("delete-selected").textContent = `Удалить выбранные (${n})`;
  $("batch-start").disabled = rotationBusy ? !packageRun : !activeCount || deleteBusy;
  $("batch-start").textContent = rotationBusy && packageRun ? "↻ Ход обновления" : `↻ Обновить выбранные (${activeCount})`;
  $("batch-select-all").disabled = rotationBusy || deleteBusy || !eligible.length;
  $("batch-select-all").checked = eligible.length > 0 && n === eligible.length;
  $("batch-select-all").indeterminate = n > 0 && n < eligible.length;
  $("batch-selection-count").textContent = `Выбрано: ${n}`;
}
function renderCampaigns() {
  const filtered = visibleCampaigns().sort((a,b)=>String(a.campaign_code).localeCompare(String(b.campaign_code),"ru",{numeric:true}));
  updateBatchSelection();
  $("campaign-count").textContent = `${filtered.length} из ${campaigns.length}`;
  const listScroll=$("campaign-list").scrollTop;
  $("campaign-list").innerHTML = filtered.length ? filtered.map(c => `
    <div class="campaign-list-entry"><input type="checkbox" class="campaign-batch-check" data-id="${c.id}" aria-label="Выбрать кампанию ${escapeHtml(c.campaign_code)}" ${batchSelected.has(c.id)?"checked":""} ${rotationBusy || deleteBusy ? "disabled" : ""}><button class="campaign-row ${selectedCampaign?.id === c.id ? "selected" : ""}" data-id="${c.id}">
      <span class="campaign-number">${escapeHtml(c.campaign_code)}</span>
      <span class="campaign-meta"><strong>${escapeHtml(c.name || "Без названия")}</strong><small>${escapeHtml(c.offer || "Без описания")}</small><span class="campaign-activity ${c.rotation_enabled === true ? "is-active" : "is-inactive"}">${c.rotation_enabled === true ? "Активна" : "Неактивна"}</span>${diagBadge(c)}</span>
      <span class="chevron">›</span>
    </button><button type="button" class="campaign-more" data-id="${c.id}" aria-label="Действия кампании ${escapeHtml(c.campaign_code)}" ${rotationBusy || deleteBusy ? "disabled" : ""}>⋯</button></div>`).join("") : `<div class="empty-state">Кампании не найдены</div>`;
  $("campaign-list").scrollTop=listScroll;
  document.querySelectorAll(".campaign-more").forEach(btn=>btn.onclick=()=>openCampaignActions(btn.dataset.id));
  document.querySelectorAll(".campaign-row").forEach(btn => btn.addEventListener("click", () => selectCampaign(btn.dataset.id)));
  document.querySelectorAll(".campaign-batch-check").forEach(box => box.addEventListener("change", () => {if(rotationBusy||deleteBusy)return; if(box.checked)batchSelected.add(box.dataset.id);else batchSelected.delete(box.dataset.id);updateBatchSelection();}));
}

$("campaign-filter").querySelectorAll("button[data-filter]").forEach(b => b.addEventListener("click", () => { setCampaignFilter(b.dataset.filter); renderCampaigns(); }));
$("batch-select-all").addEventListener("change", e=>{if(rotationBusy||deleteBusy)return;batchSelected.clear();if(e.target.checked)visibleCampaigns().forEach(c=>batchSelected.add(c.id));renderCampaigns();});

async function selectCampaign(id) {
  selectedCampaign = campaigns.find(c => c.id === id);
  if (!selectedCampaign) return;
  $("empty-selection").classList.add("hidden");
  $("campaign-detail").classList.remove("hidden");
  $("campaign-kicker").textContent = `КАМПАНИЯ ${selectedCampaign.campaign_code}`;
  $("campaign-title").textContent = selectedCampaign.name || `Кампания ${selectedCampaign.campaign_code}`;
  $("campaign-description").textContent = selectedCampaign.offer || "";
  renderRotationSetting();
  renderCampaigns();
  document.querySelector(".content-panel").scrollTop=0;
  if(window.innerWidth>=900 && document.querySelector(".workspace").getBoundingClientRect().top<0) document.querySelector(".workspace").scrollIntoView({block:"start"});
  await loadItems();
  void refreshWorkspaceStats();
}

async function loadItems() {
  const campaignId = selectedCampaign?.id;
  if (!campaignId) return;
  const { data, error } = await supabase.from("content_items").select("*")
    .eq("campaign_id", selectedCampaign.id).order("sort_order");
  if (selectedCampaign?.id !== campaignId) return;
  if (error) return toast("Ошибка загрузки контента: " + error.message);
  items = (data || []).map(item => ({ ...item, themes: normalizeThemes(item.themes) }));
  await loadEmailBanners();
  if (selectedCampaign?.id === campaignId) renderItems();
}

async function loadEmailBanners() {
  const campaignId = selectedCampaign?.id;
  if (!campaignId) return;
  const { data, error } = await supabase.from("email_banners").select("*")
    .eq("campaign_id", selectedCampaign.id)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });
  if (selectedCampaign?.id !== campaignId) return;
  if (error) {
    emailBanners = [];
    console.error("[CRM] Ошибка загрузки баннеров:", error);
    if (error.code === "42P01" || /email_banners/i.test(error.message || "")) {
      toast("Для библиотеки баннеров выполните SQL-миграцию email_banners_migration.sql.");
    } else {
      toast("Не удалось загрузить баннеры: " + error.message);
    }
    return;
  }
  emailBanners = (data || []).map(banner => ({ ...banner, themes: normalizeThemes(banner.themes) }));
}

function activeItems(channel) {
  return items
    .filter(i => i.channel === channel && i.enabled && themeAllowed(i))
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || String(a.created_at || "").localeCompare(String(b.created_at || "")));
}

// Индекс хранится отдельно для Push и Email. Ручная передача его не меняет.
function getRotationIndex(channel, count) {
  if (!selectedCampaign || count <= 0) return 0;
  const raw = Number(channel === "push"
    ? selectedCampaign.push_rotation_index
    : selectedCampaign.email_rotation_index) || 0;
  return ((raw % count) + count) % count;
}

function getCurrentRotationItem(channel) {
  const variants = activeItems(channel);
  if (!variants.length) return null;
  return variants[getRotationIndex(channel, variants.length)];
}

function renderRotationSetting() {
  if (!selectedCampaign) return;
  const enabled = selectedCampaign.rotation_enabled === true;
  $("campaign-rotation-toggle").checked = enabled;
  $("rotation-setting-status").textContent = enabled ? "Включена для пакетного обновления" : "Выключена — кампания будет пропущена";
}

async function toggleCampaignRotation(enabled) {
  if (!selectedCampaign) return;
  const campaignId = selectedCampaign.id, space = workspace;
  $("campaign-rotation-toggle").disabled = true;
  const { data, error } = await supabase.from("campaigns")
    .update({ rotation_enabled: enabled })
    .eq("id", campaignId).eq("workspace", space)
    .select("*")
    .single();
  $("campaign-rotation-toggle").disabled = false;
  if (error) {
    $("campaign-rotation-toggle").checked = selectedCampaign.rotation_enabled === true;
    toast("Не удалось сохранить участие в ротации. Проверьте, что SQL-миграция выполнена: " + error.message);
    return;
  }
  if (workspace !== space) return;
  diagInvalidate(campaignId);
  campaigns = campaigns.map(c => c.id === data.id ? data : c);
  if (selectedCampaign?.id === data.id) { selectedCampaign = data; renderRotationSetting(); }
  renderCampaigns();
  toast(enabled ? "Кампания добавлена в ротацию" : "Кампания исключена из ротации");
}

function formatItemDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit", month: "2-digit", year: "numeric"
  }).format(date);
}

function renderItemDates(item) {
  return `<div class="item-dates"><span>Создано: ${formatItemDate(item.created_at)}</span><span>Изменено: ${formatItemDate(item.updated_at || item.created_at)}</span></div>`;
}

function renderItems() {
  const allPushes = items.filter(i => i.channel === "push");
  const allEmails = items.filter(i => i.channel === "email");
  const pushes = filterItemsByTheme("push", allPushes);
  const emails = filterItemsByTheme("email", allEmails);

  $("push-count").textContent = allPushes.length;
  $("email-count").textContent = allEmails.length;

  $("push-list").innerHTML = pushes.length ? pushes.map((item, index) => `
    <article class="content-item ${item.enabled && themeAllowed(item) ? "" : "disabled-item"} ${getItemThemeClass(item.themes)}">
      <label class="toggle-wrap"><input type="checkbox" class="item-toggle" data-id="${item.id}" ${item.enabled && themeAllowed(item) ? "checked" : ""} ${themeAllowed(item) ? "" : 'disabled title="Отключено настройкой тематик"'}><span class="custom-check"></span></label>
      <div class="item-copy">
        <div class="item-title-line"><span class="item-index">${index + 1}.</span><strong>${escapeHtml(item.title)}</strong></div>
        <p>${escapeHtml(item.body)}</p>
        ${renderThemeTags(item.themes)}${themeAllowed(item) ? "" : `<small class="muted">Исключён настройкой тематик</small>`}
        ${renderItemDates(item)}
      </div>
      <button class="edit-button" data-edit="${item.id}" aria-label="Редактировать" title="Редактировать">✎</button>
      <button class="delete-button" data-delete="${item.id}" aria-label="Удалить" title="Удалить">🗑</button>
    </article>`).join("") : `<div class="empty-state">${allPushes.length ? "Нет Push-вариантов с такой тематикой." : "Пока нет Push-вариантов. Добавьте первый."}</div>`;

  $("email-list").innerHTML = emails.length ? emails.map((item, index) => `
    <article class="content-item ${item.enabled && themeAllowed(item) ? "" : "disabled-item"} ${getItemThemeClass(item.themes)}">
      <label class="toggle-wrap"><input type="checkbox" class="item-toggle" data-id="${item.id}" ${item.enabled && themeAllowed(item) ? "checked" : ""} ${themeAllowed(item) ? "" : 'disabled title="Отключено настройкой тематик"'}><span class="custom-check"></span></label>
      <div class="item-copy">
        <div class="item-title-line"><span class="item-index">${index + 1}.</span><strong>${escapeHtml(item.subject || "Без темы письма")}</strong></div>
        <p>${escapeHtml(item.preheader || "")}</p>
        <p class="muted">${escapeHtml(item.email_heading || "")}</p>
        ${renderThemeTags(item.themes)}${themeAllowed(item) ? "" : `<small class="muted">Исключён настройкой тематик</small>`}
        ${renderItemDates(item)}
      </div>
      <button class="edit-button" data-edit="${item.id}" aria-label="Редактировать" title="Редактировать">✎</button>
      <button class="delete-button" data-delete="${item.id}" aria-label="Удалить" title="Удалить">🗑</button>
    </article>`).join("") : `<div class="empty-state">${allEmails.length ? "Нет Email-вариантов с такой тематикой." : "Пока нет Email-вариантов. Добавьте первый."}</div>`;

  renderEmailBanners();
  document.querySelectorAll(".item-toggle").forEach(input =>
    input.addEventListener("change", () => toggleItem(input.dataset.id, input.checked))
  );
  document.querySelectorAll("[data-edit]").forEach(button =>
    button.addEventListener("click", () => openItemEditor(button.dataset.edit))
  );
  document.querySelectorAll("[data-delete]").forEach(button =>
    button.addEventListener("click", () => deleteItem(button.dataset.delete))
  );
  renderGenerators();
}

$("push-theme-filter").addEventListener("change", renderItems);
$("email-theme-filter").addEventListener("change", renderItems);

async function toggleItem(id, enabled) {
  const { error } = await supabase.from("content_items").update({ enabled }).eq("id", id);
  if (error) return toast("Не удалось сохранить переключатель: " + error.message);
  const item = items.find(i => i.id === id);
  if (item) item.enabled = enabled;
  diagInvalidate(item?.campaign_id||selectedCampaign?.id);
  renderItems();
}

async function deleteItem(id) {
  const item = items.find(i => i.id === id);
  if (!item) return;
  const label = item.channel === "push" ? (item.title || "этот Push") : (item.subject || "этот Email");
  if (!confirm(`Удалить вариант «${label}»? Он будет удалён из общей библиотеки для всех сотрудников.`)) return;
  const { error } = await supabase.from("content_items").delete().eq("id", id);
  if (error) return toast("Не удалось удалить вариант: " + error.message);
  items = items.filter(i => i.id !== id);
  diagInvalidate(item.campaign_id||selectedCampaign?.id);
  renderItems();
  void refreshWorkspaceStats();
  toast("Вариант удалён");
}

function buildActiveBannerValue() {
  const urls = [...new Set(emailBanners
    .filter(banner => banner.is_active && themeAllowed(banner))
    .map(banner => String(banner.url || "").trim())
    .filter(Boolean))];
  if (!urls.length) return "";
  if (urls.length === 1) return urls[0];
  return '${ChooseRandomText(' + urls.map(url => JSON.stringify(url)).join(",") + ')}';
}

let variantSaving = false;
async function switchVariant(channel, delta) {
  const campaign = selectedCampaign;
  const variants = activeItems(channel);
  if (!campaign || variants.length < 2 || variantSaving) return;
  const field = channel === "push" ? "push_rotation_index" : "email_rotation_index";
  const next = (getRotationIndex(channel, variants.length) + delta + variants.length) % variants.length;
  variantSaving = true;
  renderGenerators();
  try {
    const { error } = await supabase.from("campaigns").update({ [field]: next }).eq("id", campaign.id).select("id").single();
    if (error) throw error;
    campaigns = campaigns.map(c => c.id === campaign.id ? { ...c, [field]: next } : c);
    if (selectedCampaign?.id === campaign.id) selectedCampaign = { ...selectedCampaign, [field]: next };
  } catch (error) { toast("Не удалось переключить вариант: " + error.message); }
  finally { variantSaving = false; if (selectedCampaign) renderGenerators(); }
}
for (const channel of ["push", "email"]) {
  $(channel + "-prev").addEventListener("click", () => switchVariant(channel, -1));
  $(channel + "-next").addEventListener("click", () => switchVariant(channel, 1));
}
function renderGenerators() {
  for (const channel of ["push", "email"]) {
    for (const direction of ["prev", "next"]) $(channel + "-" + direction).disabled = variantSaving || activeItems(channel).length < 2;
  }
  const pushVariants = activeItems("push");
  const push = getCurrentRotationItem("push");
  const pushIndex = push ? pushVariants.findIndex(item => item.id === push.id) + 1 : 0;
  $("active-count").textContent = push
    ? `${pushVariants.length} активно · выбран № ${pushIndex}`
    : "Нет активных вариантов";
  $("push-title-output").textContent = push ? push.title : "Нет включённых вариантов";
  $("push-body-output").textContent = push
    ? (push.body ?? "")
    : "Нет включённых вариантов";

  const emailVariants = activeItems("email");
  const email = getCurrentRotationItem("email");
  const emailIndex = email ? emailVariants.findIndex(item => item.id === email.id) + 1 : 0;
  $("email-active-count").textContent = email
    ? `${emailVariants.length} активно · выбран № ${emailIndex}`
    : "Нет активных вариантов";
  $("email-subject-output").textContent = email ? email.subject : "Нет включённых вариантов";
  $("email-preheader-output").textContent = email ? email.preheader : "Нет включённых вариантов";
  $("email-heading-output").textContent = email ? email.email_heading : "Нет включённых вариантов";
  const bannerValue = buildActiveBannerValue();
  $("email-banner-output").textContent = bannerValue || "Нет активных баннеров";
}


document.querySelectorAll(".tab").forEach(tab => tab.addEventListener("click", () => {
  activeChannel = tab.dataset.channel;
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t === tab));
  $("push-view").classList.toggle("hidden", activeChannel !== "push");
  $("email-view").classList.toggle("hidden", activeChannel !== "email");
}));

async function copyText(text, statusId) {
  if (!text || text.includes("Нет включённых вариантов")) return toast("Сначала включите хотя бы один вариант.");
  try {
    await navigator.clipboard.writeText(text);
    $(statusId).textContent = "Скопировано!";
    setTimeout(() => $(statusId).textContent = "", 2200);
  } catch {
    toast("Браузер не разрешил копирование. Выделите результат вручную.");
  }
}

$("copy-push").addEventListener("click", () => copyText(
  `Заголовок:\n${$("push-title-output").textContent}\n\nТекст:\n${$("push-body-output").textContent}`,
  "copy-status"
));

// ==========================================
// MINDbox: передача готового Push в iOS и Android
// ==========================================

$("send-mindbox").addEventListener("click",()=>diagPrepare("push"));

$("copy-email").addEventListener("click", () => copyText(
  `Тема:\n${$("email-subject-output").textContent}\n\nПрехедер:\n${$("email-preheader-output").textContent}\n\nЗаголовок:\n${$("email-heading-output").textContent}\n\nБаннер:\n${$("email-banner-output").textContent}`,
  "email-copy-status"
));

// ========================================== 
// MINDBOX EMAIL: передача темы, прехедера, заголовка и баннера
// ==========================================

$("send-email-mindbox").addEventListener("click",()=>diagPrepare("email"));

$("campaign-rotation-toggle").addEventListener("change", (event) => toggleCampaignRotation(event.target.checked));

$("add-campaign").addEventListener("click", () => openCampaignEditor());
$("edit-campaign").addEventListener("click", () => openCampaignEditor(selectedCampaign));

function openCampaignEditor(campaign = null) {
  $("campaign-dialog-title").textContent = campaign ? "Настройки кампании" : "Новая кампания";
  $("campaign-id").value = campaign?.id || "";
  $("campaign-code").value = campaign?.campaign_code || "";
  $("campaign-code").disabled = !!campaign;
  $("campaign-name").value = campaign?.name || "";
  $("campaign-offer").value = campaign?.offer || "";
  $("campaign-mindbox-url-ios").value = campaign?.mindbox_url_ios || "";
  $("campaign-mindbox-url-android").value = campaign?.mindbox_url_android || "";
  $("campaign-mindbox-url-email").value = campaign?.mindbox_url_email || "";
  $("campaign-form-error").textContent = "";
  $("campaign-dialog").showModal();
}

$("campaign-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = $("campaign-id").value;
  const payload = {
    workspace,
    campaign_code: $("campaign-code").value.trim(),
    name: $("campaign-name").value.trim(),
    offer: $("campaign-offer").value.trim(),
    mindbox_url_ios: $("campaign-mindbox-url-ios").value.trim() || null,
    mindbox_url_android: $("campaign-mindbox-url-android").value.trim() || null,
    mindbox_url_email: $("campaign-mindbox-url-email").value.trim() || null
  };

  const query = id
    ? supabase.from("campaigns").update(payload).eq("id", id).select().single()
    : supabase.from("campaigns").insert({ ...payload, rotation_enabled: true }).select().single();

  const { data, error } = await query;

  if (error) {
    $("campaign-form-error").textContent = error.message;
    return;
  }

  signalEdit();
  $("campaign-dialog").close();
  await loadCampaigns();
  if (data) await selectCampaign(data.id);
  toast("Кампания сохранена");
});

function setChannelFields(channel) {
  const isPush = channel === "push";
  $("push-fields").classList.toggle("hidden", !isPush);
  $("email-fields").classList.toggle("hidden", isPush);

  ["item-title", "item-body"].forEach(id => {
    $(id).disabled = !isPush;
    $(id).required = isPush;
  });

  ["item-subject", "item-preheader", "item-heading"].forEach(id => {
    $(id).disabled = isPush;
    $(id).required = false;
  });

  $("item-email-body").disabled = isPush;
}

function openItemEditor(id = null, channel = activeChannel) {
  const item = id ? items.find(i => i.id === id) : null;
  const actualChannel = item?.channel || channel;

  $("item-dialog-title").textContent = item ? "Редактировать вариант" : "Новый вариант";
  $("item-id").value = item?.id || "";
  $("item-channel").value = actualChannel;
  setChannelFields(actualChannel);

  $("item-title").value = item?.title || "";
  $("item-body").value = item?.body || "";
  $("item-subject").value = item?.subject || "";
  $("item-preheader").value = item?.preheader || "";
  $("item-heading").value = item?.email_heading || "";
  $("item-email-body").value = item?.email_body || "";

  setSelectedThemes(item?.themes || []);
  $("item-form-error").textContent = "";
  $("item-dialog").showModal();
}

$("add-email").addEventListener("click", () => openItemEditor(null, "email"));
$("add-push").addEventListener("click", () => openItemEditor(null, "push"));

$("item-form").addEventListener("submit", async (e) => {
  e.preventDefault();

  const id = $("item-id").value;
  const channel = $("item-channel").value;
  const selectedThemes = getSelectedThemes();

  const payload = {
    campaign_id: selectedCampaign.id,
    channel,
    title: channel === "push" ? $("item-title").value.trim() : "",
    body: channel === "push" ? $("item-body").value.trim() : "",
    subject: channel === "email" ? $("item-subject").value.trim() : "",
    preheader: channel === "email" ? $("item-preheader").value.trim() : "",
    email_heading: channel === "email" ? $("item-heading").value.trim() : "",
    email_body: channel === "email" ? $("item-email-body").value.trim() : "",
    // Колонка themes в Supabase имеет тип text — сохраняем JSON-строку.
    themes: JSON.stringify(selectedThemes),
    enabled: id ? (items.find(i=>i.id===id)?.enabled ?? false) : true,
    sort_order: id
      ? (items.find(i => i.id === id)?.sort_order || items.filter(i => i.channel === channel).length + 1)
      : items.filter(i => i.channel === channel).length + 1
  };

  if (channel === "push" && (!payload.title || !payload.body)) {
    $("item-form-error").textContent = "Заполните заголовок и текст Push.";
    return;
  }

  const query = id
    ? supabase.from("content_items").update(payload).eq("id", id)
    : supabase.from("content_items").insert(payload);

  const { error } = await query;
  if (error) {
    $("item-form-error").textContent = error.message;
    return;
  }

  signalEdit();
  $("item-dialog").close();
  diagInvalidate(selectedCampaign?.id);
  await loadItems();
  void refreshWorkspaceStats();
  toast("Вариант сохранён");
});

// ==========================================
// ОТДЕЛЬНАЯ БИБЛИОТЕКА EMAIL-БАННЕРОВ
// ==========================================

const bannerThemeOptions = ["Зима", "Новый год", "1 сентября", "Чёрная пятница", "Весна", "Лето", "Осень", "Гендерные"];

function bannerThemeSelect(banner) {
  const selected = banner.themes?.[0] || "__none__";
  return `<select class="banner-theme-select" data-banner-theme="${banner.id}" aria-label="Тематика баннера">
    <option value="__none__" ${selected === "__none__" ? "selected" : ""}>Без сезона</option>
    ${bannerThemeOptions.map(theme => `<option value="${escapeHtml(theme)}" ${selected === theme ? "selected" : ""}>${escapeHtml(themeLabels[theme] || theme)}</option>`).join("")}
  </select>`;
}

function renderBannerGroup(banners, heading, emptyText) {
  if (!banners.length) return `<section class="banner-group"><div class="banner-group-head"><strong>${heading}</strong><span class="muted tiny">0</span></div><p class="muted tiny">${emptyText}</p></section>`;
  return `<section class="banner-group">
    <div class="banner-group-head"><strong>${heading}</strong><span class="muted tiny">${banners.length}</span></div>
    <div class="email-banners-list">${banners.map(banner => `
      <article class="email-banner-row ${getItemThemeClass(banner.themes)} ${banner.is_active && themeAllowed(banner) ? "" : "disabled-item"}">
        <a class="email-banner-thumb" href="${Diagnostics.bannerURLValid(banner.url)?escapeHtml(banner.url):'#'}" target="_blank" rel="noopener noreferrer" title="Открыть баннер">
          <img src="${Diagnostics.bannerURLValid(banner.url)?escapeHtml(banner.url):'data:,'}" alt="Превью баннера" loading="lazy">
        </a>
        <div class="email-banner-info">
          <a href="${Diagnostics.bannerURLValid(banner.url)?escapeHtml(banner.url):'#'}" target="_blank" rel="noopener noreferrer" class="email-banner-url">${escapeHtml(banner.url)}</a>
          ${bannerThemeSelect(banner)}${themeAllowed(banner) ? "" : `<small class="muted">Исключён настройкой тематик</small>`}
        </div>
        <label class="banner-active-toggle"><input type="checkbox" data-banner-active="${banner.id}" ${banner.is_active && themeAllowed(banner) ? "checked" : ""} ${themeAllowed(banner) ? "" : 'disabled title="Отключено настройкой тематик"'}> Активен</label>
        <button class="delete-button" data-delete-banner="${banner.id}" type="button" title="Удалить баннер" aria-label="Удалить баннер">🗑</button>
      </article>`).join("")}
    </div>
  </section>`;
}

function renderEmailBanners() {
  const container = $("email-banners-list");
  if (!container) return;
  const active = emailBanners.filter(banner => banner.is_active && themeAllowed(banner));
  const inactive = emailBanners.filter(banner => !banner.is_active || !themeAllowed(banner));
  container.innerHTML =
    renderBannerGroup(active, "АКТИВНЫЕ БАННЕРЫ", "Пока нет активных баннеров.") +
    renderBannerGroup(inactive, "НЕАКТИВНЫЕ БАННЕРЫ", "Неактивных баннеров пока нет.");

  container.querySelectorAll("[data-banner-theme]").forEach(select => select.addEventListener("change", async () => {
    const value = select.value;
    const themes = value === "__none__" ? [] : [value];
    const { error } = await supabase.from("email_banners").update({ themes }).eq("id", select.dataset.bannerTheme);
    if (error) return toast("Не удалось изменить тематику баннера: " + error.message);
    const banner = emailBanners.find(item => item.id === select.dataset.bannerTheme);
    if (banner) banner.themes = themes;
    diagInvalidate(banner?.campaign_id||selectedCampaign?.id);
    renderEmailBanners();
    renderGenerators();
    toast("Тематика баннера сохранена.");
  }));

  container.querySelectorAll("[data-banner-active]").forEach(input => input.addEventListener("change", async () => {
    const { error } = await supabase.from("email_banners").update({ is_active: input.checked }).eq("id", input.dataset.bannerActive);
    if (error) { input.checked = !input.checked; return toast("Не удалось изменить активность баннера: " + error.message); }
    const banner = emailBanners.find(item => item.id === input.dataset.bannerActive);
    if (banner) banner.is_active = input.checked;
    diagInvalidate(banner?.campaign_id||selectedCampaign?.id);
    renderEmailBanners();
    renderGenerators();
  }));

  container.querySelectorAll("[data-delete-banner]").forEach(button => button.addEventListener("click", async () => {
    const banner = emailBanners.find(item => item.id === button.dataset.deleteBanner);
    if (!banner || !confirm("Удалить этот баннер из кампании?")) return;
    const { error } = await supabase.from("email_banners").delete().eq("id", banner.id);
    if (error) return toast("Не удалось удалить баннер: " + error.message);
    emailBanners = emailBanners.filter(item => item.id !== banner.id);
    diagInvalidate(banner.campaign_id||selectedCampaign?.id);
    renderEmailBanners();
    renderGenerators();
    void refreshWorkspaceStats();
    toast("Баннер удалён.");
  }));
}

function addBannerInputRow() {
  const row = document.createElement("div");
  row.className = "banner-input-row";
  row.innerHTML = `<label>URL баннера<input type="url" class="new-banner-url" placeholder="https://email-images.mindbox.ru/..." autocomplete="url"></label>
    <label>Тематика<select class="new-banner-theme"><option value="">Без сезона</option>${bannerThemeOptions.map(theme => `<option value="${escapeHtml(theme)}">${escapeHtml(themeLabels[theme] || theme)}</option>`).join("")}</select></label>
    <label class="banner-new-active"><input type="checkbox" class="new-banner-active" checked> Активен</label>`;
  $("banner-input-rows").append(row);
}

$("add-email-banners")?.addEventListener("click", () => {
  $("banner-input-rows").innerHTML = "";
  for (let i = 0; i < 7; i++) addBannerInputRow();
  $("banners-form-error").textContent = "";
  $("banners-dialog").showModal();
});

$("add-banner-input")?.addEventListener("click", addBannerInputRow);

$("banners-form")?.addEventListener("submit", async event => {
  event.preventDefault();
  const rows = [...document.querySelectorAll(".banner-input-row")];
  const payload = rows.map((row, index) => ({
    campaign_id: selectedCampaign.id,
    url: row.querySelector(".new-banner-url").value.trim(),
    themes: row.querySelector(".new-banner-theme").value ? [row.querySelector(".new-banner-theme").value] : [],
    is_active: row.querySelector(".new-banner-active").checked,
    sort_order: emailBanners.length + index + 1
  })).filter(item => item.url);

  if (!payload.length) {
    $("banners-form-error").textContent = "Добавьте хотя бы одну ссылку на баннер.";
    return;
  }
  const invalid = payload.find(item => {
    try { const url = new URL(item.url); return !["http:", "https:"].includes(url.protocol); }
    catch { return true; }
  });
  if (invalid) {
    $("banners-form-error").textContent = "Проверьте ссылки: используйте полные URL, начинающиеся с https://.";
    return;
  }
  const uniquePayload = [...new Map(payload.map(item => [item.url, item])).values()];
  if (uniquePayload.length !== payload.length) {
    $("banners-form-error").textContent = "В списке есть повторяющиеся ссылки. Удалите дубликаты перед сохранением.";
    return;
  }

  const submit = $("banners-form").querySelector('button[type="submit"]');
  submit.disabled = true;
  const { error } = await supabase.from("email_banners").insert(uniquePayload);
  submit.disabled = false;
  if (error) {
    $("banners-form-error").textContent = error.message;
    return;
  }
  $("banners-dialog").close();
  diagInvalidate(selectedCampaign?.id);
  await loadEmailBanners();
  renderEmailBanners();
  renderGenerators();
  void refreshWorkspaceStats();
  toast(`Добавлено баннеров: ${uniquePayload.length}.`);
});

document.querySelectorAll("[data-close]").forEach(button =>
  button.addEventListener("click", () => $(button.dataset.close).close())
);



// ==========================================
// ПОЛНЫЙ ЭКСПОРТ И МАССОВЫЙ ИМПОРТ EXCEL
// ==========================================
const EXPORT_THEME_LIST = ["Зима", "Новый год", "1 сентября", "Чёрная пятница", "Весна", "Лето", "Осень", "Гендерные"];
let pendingImport = null;

function excelBool(value, fallback = true) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  const v = String(value).trim().toLowerCase();
  if (["да", "yes", "true", "1", "вкл", "активен"].includes(v)) return true;
  if (["нет", "no", "false", "0", "выкл", "неактивен"].includes(v)) return false;
  return fallback;
}

function excelThemes(value, row = {}) {
  if (Array.isArray(value)) return value.filter(Boolean);
  if (typeof value === "string" && value.trim()) {
    try { const parsed = JSON.parse(value); if (Array.isArray(parsed)) return parsed; } catch {}
    if (EXPORT_THEME_LIST.includes(value.trim())) return [value.trim()];
    return value.split(/[;,|]/).map(x => x.trim()).filter(x => EXPORT_THEME_LIST.includes(x));
  }
  return EXPORT_THEME_LIST.filter(theme => excelBool(row[theme], false));
}

function sheetRows(workbook, names) {
  const name = names.find(n => workbook.SheetNames.includes(n));
  return name ? XLSX.utils.sheet_to_json(workbook.Sheets[name], { defval: "", raw: false }) : [];
}

function getCell(row, ...names) {
  for (const name of names) if (row[name] !== undefined && row[name] !== null && row[name] !== "") return row[name];
  return "";
}

function makeWorkbookSheet(rows, name, widths) {
  const ws = XLSX.utils.json_to_sheet(rows);
  if (widths) ws["!cols"] = widths.map(w => ({ wch: w }));
  return ws;
}

async function fetchAll(table) {
  const rows = [];
  for (let offset = 0; ; offset += 500) {
    const {data,error} = await supabase.from(table).select("*").order("id").range(offset, offset+499);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 500) return rows;
  }
}
async function exportAllCampaigns(all = false) {
  const button = $("export-campaigns");
  button.disabled = true;
  button.textContent = "Готовим файл…";
  try {
    const requested = workspace;
    const [allCs, allIts, allBs] = await Promise.all([fetchAll("campaigns"), fetchAll("content_items"), fetchAll("email_banners")]);
    const cs = allCs.filter(c => all || c.workspace === requested);
    const ids = new Set(cs.map(c => c.id));
    const its = allIts.filter(i => ids.has(i.campaign_id));
    const bs = allBs.filter(b => ids.has(b.campaign_id));
    const campaignById = Object.fromEntries(cs.map(c => [c.id, c]));
    const campaignRows = cs.map(c => ({
      "Пространство": c.workspace, "№ кампании": c.campaign_code, "Категория кампании": c.name || "", "Оффер кампании": c.offer || "",
      "Ссылка Mindbox iOS": c.mindbox_url_ios || "", "Ссылка Mindbox Android": c.mindbox_url_android || "",
      "Ссылка Mindbox Email": c.mindbox_url_email || "", "Участвует в ротации": c.rotation_enabled === true ? "Да" : "Нет",
      "Индекс ротации Push": c.push_rotation_index ?? 0, "Индекс ротации Email": c.email_rotation_index ?? 0,
      "Создано": c.created_at || "", "Изменено": c.updated_at || ""
    }));
    const itemRows = channel => its.filter(i => i.channel === channel).map(i => {
      const c = campaignById[i.campaign_id] || {};
      const themes = normalizeThemes(i.themes);
      const base = {
        "Пространство": c.workspace, "№ кампании": c.campaign_code || "", "Категория кампании": c.name || "", "Оффер кампании": c.offer || "",
        "№ варианта": i.sort_order, "Активен": i.enabled ? "Да" : "Нет",
        "Ссылка Mindbox iOS": c.mindbox_url_ios || "", "Ссылка Mindbox Android": c.mindbox_url_android || "",
        "Ссылка Mindbox Email": c.mindbox_url_email || "", "Темы": JSON.stringify(themes),
        "Создано": i.created_at || "", "Изменено": i.updated_at || ""
      };
      if (channel === "push") return { ...base, "Заголовок": i.title || "", "Текст": i.body || "", ...Object.fromEntries(EXPORT_THEME_LIST.map(t => [t, themes.includes(t) ? "Да" : "Нет"])) };
      return { ...base, "Тема письма": i.subject || "", "Прехедер": i.preheader || "", "Заголовок письма": i.email_heading || "", "Текст письма": i.email_body || "" };
    });
    const bannerRows = bs.map(b => ({
      "Пространство": campaignById[b.campaign_id]?.workspace || "", "№ кампании": campaignById[b.campaign_id]?.campaign_code || "", "URL баннера": b.url || "",
      "Темы": JSON.stringify(b.themes || []), "Активен": b.is_active ? "Да" : "Нет", "Порядок": b.sort_order ?? 0,
      ...Object.fromEntries(EXPORT_THEME_LIST.map(t => [t, (b.themes || []).includes(t) ? "Да" : "Нет"]))
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, makeWorkbookSheet(campaignRows, "Кампании", [14, 24, 34, 55, 55, 55, 18, 18, 18, 24, 24]), "Кампании");
    XLSX.utils.book_append_sheet(wb, makeWorkbookSheet(itemRows("push"), "Push", [14, 22, 30, 12, 12, 45, 45, 45, 20, 45, 45, 28, 28, 28, 28, 28, 28, 28, 28]), "Push");
    XLSX.utils.book_append_sheet(wb, makeWorkbookSheet(itemRows("email"), "Email", [14, 22, 30, 12, 12, 45, 45, 45, 20, 45, 45, 28, 28, 28, 28]), "Email");
    XLSX.utils.book_append_sheet(wb, makeWorkbookSheet(bannerRows, "Баннеры", [14, 70, 24, 12, 12, 18, 18, 18, 18, 18, 18, 18, 18]), "Баннеры");
    XLSX.writeFile(wb, `CRM_Content_Library_Export_${all ? "all" : requested}_${new Date().toISOString().slice(0,10)}.xlsx`);
    toast(`Экспорт готов: ${cs.length} кампаний, ${its.length} вариантов, ${bs.length} баннеров`);
  } catch (error) {
    console.error("[CRM] Ошибка экспорта:", error);
    toast("Ошибка экспорта: " + (error.message || error));
  } finally {
    button.disabled = false;
    button.textContent = "↑ Экспорт раздела";
  }
}

function normalizeImportWorkbook(workbook) {
  const knownSheetNames = ["Кампании", "Campaigns", "Push", "Пуши", "Email", "Письма", "Баннеры", "Email-баннеры", "Banners"];
  const campaignRows = sheetRows(workbook, ["Кампании", "Campaigns"]);
  let pushRows = sheetRows(workbook, ["Push", "Пуши"]);
  const emailRows = sheetRows(workbook, ["Email", "Письма"]);
  const bannerRows = sheetRows(workbook, ["Баннеры", "Email-баннеры", "Banners"]);
  // Поддержка исходного однолистового Excel/CSV с колонками Push.
  if (!campaignRows.length && !pushRows.length && !emailRows.length && !bannerRows.length && workbook.SheetNames.length === 1) {
    pushRows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { defval: "", raw: false });
  }
  const campaignsMap = new Map();
  const issues = [];
  const itemRows = [];
  const banners = [];

  const addCampaign = (row, rowNo, sheetName) => {
    const code = String(getCell(row, "№ кампании", "Код кампании", "campaign_code", "Номер кампании")).trim();
    if (!code) { issues.push(`${sheetName}, строка ${rowNo}: не указан номер кампании`); return null; }
    const rawSpace = String(getCell(row, "Пространство", "workspace")).trim();
    const space = rawSpace || workspace;
    if (!canUse(space)) { issues.push(`${sheetName}, строка ${rowNo}: нет доступа к пространству ${space}`); return null; }
    const key = JSON.stringify([space, code]);
    const current = campaignsMap.get(key) || { campaign_code: code, workspace: space };
    const name = getCell(row, "Категория кампании", "Название кампании", "name");
    const offer = getCell(row, "Оффер кампании", "Оффер", "offer");
    const ios = getCell(row, "Ссылка Mindbox iOS", "Mindbox iOS", "mindbox_url_ios");
    const android = getCell(row, "Ссылка Mindbox Android", "Mindbox Android", "mindbox_url_android");
    const emailUrl = getCell(row, "Ссылка Mindbox Email", "Mindbox Email", "mindbox_url_email");
    if (name !== "") current.name = String(name);
    if (offer !== "") current.offer = String(offer);
    if (ios !== "") current.mindbox_url_ios = String(ios);
    if (android !== "") current.mindbox_url_android = String(android);
    if (emailUrl !== "") current.mindbox_url_email = String(emailUrl);
    const rot = getCell(row, "Участвует в ротации", "rotation_enabled");
    if (rot !== "") current.rotation_enabled = excelBool(rot, false);
    const pi = getCell(row, "Индекс ротации Push", "push_rotation_index");
    const ei = getCell(row, "Индекс ротации Email", "email_rotation_index");
    if (pi !== "") current.push_rotation_index = Number(pi) || 0;
    if (ei !== "") current.email_rotation_index = Number(ei) || 0;
    campaignsMap.set(key, current);
    return key;
  };
  campaignRows.forEach((r, i) => addCampaign(r, i + 2, "Кампании"));

  for (const [channel, rows, sheetName] of [["push", pushRows, "Push"], ["email", emailRows, "Email"]]) {
    rows.forEach((r, i) => {
      const rowNo = i + 2;
      const code = addCampaign(r, rowNo, sheetName);
      if (!code) return;
      const variantRaw = getCell(r, "№ варианта", "№ варианта Push", "№ варианта Email", "Вариант", "sort_order");
      const variant = Number(variantRaw);
      if (!Number.isInteger(variant) || variant < 1) { issues.push(`${sheetName}, строка ${rowNo}: номер варианта должен быть целым числом от 1`); return; }
      const themes = excelThemes(getCell(r, "Темы", "themes"), r);
      const item = { campaign_code: code, channel, sort_order: variant, enabled: excelBool(getCell(r, "Активен", "Включён", "enabled"), true), themes };
      if (channel === "push") {
        item.title = String(getCell(r, "Заголовок", "Заголовок Push", "title"));
        item.body = String(getCell(r, "Текст", "Текст Push", "body"));
        if (!item.title.trim() || !item.body.trim()) issues.push(`${sheetName}, строка ${rowNo}: у Push должны быть заполнены заголовок и текст`);
      } else {
        item.subject = String(getCell(r, "Тема письма", "Тема", "subject"));
        item.preheader = String(getCell(r, "Прехедер", "preheader"));
        item.email_heading = String(getCell(r, "Заголовок письма", "Заголовок", "email_heading"));
        item.email_body = String(getCell(r, "Текст письма", "HTML", "Текст", "email_body"));
      }
      itemRows.push(item);
    });
  }
  bannerRows.forEach((r, i) => {
    const code = addCampaign(r, i + 2, "Баннеры");
    const url = String(getCell(r, "URL баннера", "Ссылка", "url")).trim();
    if (!code || !url) { if (code) issues.push(`Баннеры, строка ${i + 2}: не указан URL`); return; }
    banners.push({ campaign_code: code, url, themes: excelThemes(getCell(r, "Темы", "themes"), r), is_active: excelBool(getCell(r, "Активен", "Активность", "is_active"), true), sort_order: Number(getCell(r, "Порядок", "sort_order")) || i + 1 });
  });

  const seen = new Set();
  for (const item of itemRows) {
    const key = `${item.campaign_code}|${item.channel}|${item.sort_order}`;
    if (seen.has(key)) issues.push(`Дубликат варианта: кампания ${item.campaign_code}, ${item.channel}, вариант ${item.sort_order}`);
    seen.add(key);
  }
  for(const item of itemRows) for(const key of ["title","body","subject","preheader","email_heading"]) if(/[\uE000-\uF8FF\uFFFD]/u.test(item[key]||"")) issues.push(`Подозрительный символ Unicode: ${item.campaign_code}, ${item.channel}, ${item.sort_order}, ${key}`);
  return { campaigns: [...campaignsMap.values()], items: itemRows, banners, issues };
}

// Preserve supplementary Unicode characters before SheetJS parses XML entities.
function decodeSupplementaryXml(xml) {
  return xml.replace(/&#(x[0-9a-f]+|[0-9]+);/gi,(entity,n)=>{
    const cp=n[0].toLowerCase()==="x"?parseInt(n.slice(1),16):Number(n);
    return cp>0xffff && cp<=0x10ffff?String.fromCodePoint(cp):entity;
  });
}
async function readUnicodeWorkbook(buffer) {
  const bytes=new Uint8Array(buffer);
  if(bytes[0]===80&&bytes[1]===75){
    if(!window.JSZip)throw Error("Не загрузился модуль Unicode. Обновите страницу.");
    const zip=await JSZip.loadAsync(buffer);
    for(const name of Object.keys(zip.files)){
      if(!/^xl\/.*\.xml$/i.test(name)||zip.files[name].dir)continue;
      const xml=await zip.file(name).async("string");
      const fixed=decodeSupplementaryXml(xml);
      if(fixed!==xml)zip.file(name,fixed);
    }
    buffer=await zip.generateAsync({type:"arraybuffer"});
  }
  return XLSX.read(buffer,{type:"array"});
}
async function prepareImport(file) {
  if (!window.XLSX) return toast("Не загрузилась библиотека Excel. Обновите страницу и попробуйте ещё раз.");
  try {
    const data = await file.arrayBuffer();
    const wb = await readUnicodeWorkbook(data);
    const plan = normalizeImportWorkbook(wb);
    if (!plan.campaigns.length && !plan.items.length && !plan.banners.length) throw new Error("В файле не найдены листы «Кампании», «Push», «Email» или «Баннеры».");
    pendingImport = plan;
    $("import-progress-box").hidden=true;
    const campaignCodes = plan.campaigns.map(c => `${workspaces[c.workspace]} / ${c.campaign_code}`);
    const existing = new Set((await fetchAll("campaigns")).map(c => `${workspaces[c.workspace]} / ${c.campaign_code}`));
    const newCount = campaignCodes.filter(c => !existing.has(c)).length;
    const updateCount = campaignCodes.length - newCount;
    $("import-summary").textContent = `Кампаний: ${campaignCodes.length} (${newCount} новых, ${updateCount} будут обновлены). Вариантов: ${plan.items.length}. Баннеров: ${plan.banners.length}.`;
    const preview = $("import-preview");
    preview.innerHTML = `<p class="good">Будут обработаны кампании: ${campaignCodes.map(escapeHtml).join(", ") || "—"}</p><p>Push: ${plan.items.filter(x=>x.channel==="push").length}; Email: ${plan.items.filter(x=>x.channel==="email").length}; баннеры: ${plan.banners.length}.</p>${plan.issues.length ? `<p class="bad"><strong>Ошибки (${plan.issues.length}):</strong></p><ul>${plan.issues.map(x=>`<li class="bad">${escapeHtml(x)}</li>`).join("")}</ul>` : `<p class="good">Ошибок проверки не найдено.</p>`}<p class="muted">Отсутствующие в файле кампании и варианты не удаляются. Существующие варианты обновляются по номеру кампании, каналу и номеру варианта.</p>`;
    $("import-error").textContent = "";
    $("confirm-import").disabled = plan.issues.length > 0;
    $("confirm-import").textContent = plan.issues.length ? "Исправьте ошибки в файле" : "Подтвердить импорт";
    $("import-dialog").showModal();
  } catch (error) {
    console.error("[CRM] Ошибка чтения файла:", error);
    toast("Не удалось прочитать файл: " + error.message);
  }
}

async function commitImport() {
  if (!pendingImport || pendingImport.issues.length || pendingImport.campaigns.some(c=>!canUse(c.workspace))) return;
  const button = $("confirm-import");
  button.disabled = true;
  button.textContent = "Импортируем…";
  $("import-dialog").querySelectorAll("[data-close]").forEach(b=>b.disabled=true);
  const errors = [];
  const total=pendingImport.campaigns.length+pendingImport.items.length+pendingImport.banners.length;
  let processed=0; $("import-progress-box").hidden=false; $("import-progress").max=total; $("import-progress").value=0;
  const tick=(stage)=>{$("import-progress").value=processed;$("import-progress-text").textContent=`${stage}: ${processed} из ${total} · ${Math.round(processed/total*100)}%`;};
  tick("Кампании");
  let campaignCount = 0, itemCount = 0, bannerCount = 0;
  try {
    const campaignIds = {};
    for (const c of pendingImport.campaigns) {
      const payload = { ...c };
      const { data: existing, error: lookupError } = await supabase.from("campaigns").select("id").eq("workspace", c.workspace).eq("campaign_code", c.campaign_code).maybeSingle();
      if (lookupError) { errors.push(`Кампания ${c.campaign_code}: ${lookupError.message}`); continue; }
      const { data, error } = existing
        ? await supabase.from("campaigns").update(payload).eq("id", existing.id).select().single()
        : await supabase.from("campaigns").insert({ rotation_enabled: true, ...payload }).select().single();
      if (error) { errors.push(`Кампания ${c.campaign_code}: ${error.message}`); continue; }
      campaignIds[JSON.stringify([c.workspace,c.campaign_code])] = data.id;
      campaignCount++; processed++; tick("Кампании");
    }
    const existingItems = await fetchAll("content_items");
    for (const item of pendingImport.items) {
      const campaignId = campaignIds[item.campaign_code];
      if (!campaignId) { errors.push(`Вариант ${item.campaign_code}/${item.channel}/${item.sort_order}: кампания не сохранена`); continue; }
      const { campaign_code, ...fields } = item;
      const match = (existingItems || []).find(x => x.campaign_id === campaignId && x.channel === item.channel && Number(x.sort_order) === Number(item.sort_order));
      const result = match
        ? await supabase.from("content_items").update(fields).eq("id", match.id)
        : await supabase.from("content_items").insert({ campaign_id: campaignId, ...fields });
      if (result.error) errors.push(`Вариант ${campaign_code}/${item.channel}/${item.sort_order}: ${result.error.message}`);
      else {itemCount++; processed++; tick("Push и Email");}
    }
    if (pendingImport.banners.length) {
      const existingBanners = await fetchAll("email_banners");
      for (const banner of pendingImport.banners) {
        const campaignId = campaignIds[banner.campaign_code];
        if (!campaignId) { errors.push(`Баннер кампании ${banner.campaign_code}: кампания не сохранена`); continue; }
        const match = (existingBanners || []).find(x => x.campaign_id === campaignId && x.url === banner.url);
        const payload = { campaign_id: campaignId, url: banner.url, themes: banner.themes, is_active: banner.is_active, sort_order: banner.sort_order };
        const result = match
          ? await supabase.from("email_banners").update(payload).eq("id", match.id)
          : await supabase.from("email_banners").insert(payload);
        if (result.error) errors.push(`Баннер ${banner.campaign_code}: ${result.error.message}`);
        else {bannerCount++; processed++; tick("Баннеры");}
      }
    }
    if (errors.length) {
      $("import-error").textContent = `Импорт завершён не полностью. Кампаний: ${campaignCount}, вариантов: ${itemCount}, баннеров: ${bannerCount}. Ошибки: ${errors.slice(0, 8).join(" | ")}`;
      $("import-dialog").querySelectorAll("[data-close]").forEach(b=>b.disabled=false);
      button.disabled = false;
      button.textContent = "Повторить после исправлений";
      console.error("[CRM] Ошибки массового импорта:", errors);
      return;
    }
    $("import-dialog").querySelectorAll("[data-close]").forEach(b=>b.disabled=false);
    $("import-dialog").close();
    pendingImport = null;
    await loadCampaigns();
    if (selectedCampaign) await selectCampaign(selectedCampaign.id);
    toast(`Импорт готов: ${campaignCount} кампаний, ${itemCount} вариантов, ${bannerCount} баннеров`);
  } catch (error) {
    $("import-dialog").querySelectorAll("[data-close]").forEach(b=>b.disabled=false);
    $("import-error").textContent = "Импорт прерван: " + error.message;
    button.disabled = false;
    button.textContent = "Повторить после исправлений";
    console.error("[CRM] Импорт прерван:", error);
  }
}

$("export-campaigns")?.addEventListener("click", () => exportAllCampaigns(false));
$("export-all-workspaces")?.addEventListener("click", () => exportAllCampaigns(true));
$("import-campaigns")?.addEventListener("click", () => $("import-file").click());
$("import-file")?.addEventListener("change", event => {
  const file = event.target.files?.[0];
  if (file) prepareImport(file);
  event.target.value = "";
});
$("confirm-import")?.addEventListener("click", commitImport);
$("import-dialog").addEventListener("cancel",e=>{if($("confirm-import").textContent==="Импортируем…")e.preventDefault();});
// Repair only fields whose stored value exactly matches the truncated source.
$("repair-emoji").onclick=()=>{if(!rotationBusy)$("repair-file").click();};
$("repair-file").onchange=async e=>{const file=e.target.files?.[0];e.target.value="";if(!file||rotationBusy)return;const b=$("repair-emoji");b.disabled=true;try{
 const plan=normalizeImportWorkbook(await readUnicodeWorkbook(await file.arrayBuffer()));if(plan.issues.length)throw Error(plan.issues.slice(0,3).join("; "));
 const cs=await fetchAll("campaigns"), existing=await fetchAll("content_items"), byKey=new Map(cs.map(c=>[JSON.stringify([c.workspace,String(c.campaign_code)]),c.id]));const changes=[];
 const truncated=s=>Array.from(s,c=>c.codePointAt(0)>65535?String.fromCharCode(c.codePointAt(0)&65535):c).join("");
 for(const src of plan.items){const id=byKey.get(src.campaign_code);if(!id||JSON.parse(src.campaign_code)[0]!==workspace)continue;const matches=existing.filter(x=>x.campaign_id===id&&x.channel===src.channel&&Number(x.sort_order)===Number(src.sort_order));if(matches.length!==1)continue;const old=matches[0],fields={},before={};for(const k of ["title","body","subject","preheader","email_heading"]){const v=src[k];if(typeof v!=="string"||typeof old[k]!=="string"||v===old[k])continue; if(truncated(v)===old[k]){fields[k]=v;before[k]=old[k];}}if(Object.keys(fields).length)changes.push({id:old.id,fields,before});}
 if(!changes.length)return alert("Не найдено точных совпадений повреждённых эмодзи. Ничего не изменено. Если символы остались, пришлите экспорт базы для сравнения.");if(!confirm(`Восстановить эмодзи в ${changes.length} вариантах? Изменятся только совпавшие текстовые поля.`))return;
 let ok=0,fail=0;for(const c of changes){let q=supabase.from("content_items").update(c.fields).eq("id",c.id);for(const [k,v] of Object.entries(c.before))q=q.eq(k,v);const {data,error}=await q.select("id");if(error||!data?.length)fail++;else ok++;b.textContent=`Эмодзи: ${ok+fail}/${changes.length}`;}await loadCampaigns();if(selectedCampaign)await selectCampaign(selectedCampaign.id);alert(`Восстановлено вариантов: ${ok}. Не обновлено: ${fail}.`);
 }catch(err){alert("Ошибка восстановления: "+err.message);}finally{b.disabled=false;b.textContent="Восстановить эмодзи из Excel";}};

const allThemeKeys = ["__none__", ...Object.keys(themeLabels)];
function themeAllowed(item) {
  if (!themesReady) return false;
  if (allowedThemes === null || allThemeKeys.every(k => allowedThemes.includes(k))) return true;
  const keys = normalizeThemes(item.themes);
  return (keys.length ? keys : ["__none__"]).some(k => allowedThemes.includes(k));
}
async function loadThemeSettings(space) {
  const {data,error} = await supabase.rpc('cvm_get_workspace_themes');
  if (space !== workspace) return;
  themesReady = !error;
  allowedThemes = Array.isArray(data?.[space]) ? data[space] : null;
  if(error) toast("Настройки тематик недоступны. Выполните SQL-миграцию.");
}
let themeDialogSpace;
let resetAllThemeActivity = false;
function setThemeChecks(keys) { $("themes-options").querySelectorAll("input").forEach(i=>i.checked=keys.includes(i.value)); }
$("themes-open").addEventListener("click",async()=>{
  const space=workspace; await loadThemeSettings(space); if(space!==workspace)return;
  if(!themesReady)return;
  resetAllThemeActivity=false; themeDialogSpace=space; $("themes-space").textContent=workspaces[space]; $("themes-error").textContent="";
  $("themes-options").innerHTML=allThemeKeys.map(k=>`<label class="theme-option"><input type="checkbox" value="${escapeHtml(k)}">${escapeHtml(themeLabels[k]||"Без тематики (нейтральные)")}</label>`).join("");
  const presets=[["Все",allThemeKeys],["Ни одной",[]],["Нейтральные",["__none__"]],... ["Зима","Весна","Лето","Осень","1 сентября"].map(k=>[k,["__none__",k]]),["Новый год",["__none__","Зима","Новый год"]]];
  $("themes-presets").replaceChildren(...presets.map(([label,keys])=>{const b=document.createElement("button");b.type="button";b.className="secondary";b.textContent=label;b.onclick=()=>{resetAllThemeActivity=label==="Все";setThemeChecks(keys);};return b;}));
  $("themes-options").onchange=()=>{resetAllThemeActivity=false;};
  setThemeChecks(allowedThemes??allThemeKeys); $("themes-dialog").showModal();
});
$("themes-save").addEventListener("click",async()=>{
  const space=themeDialogSpace; const keys=[...$("themes-options").querySelectorAll("input:checked")].map(i=>i.value);
  const resetAll=resetAllThemeActivity && allThemeKeys.every(k=>keys.includes(k));
  if(resetAll && !confirm("Включить весь контент выбранного пространства, включая ранее отключённые вручную Push, Email и баннеры?")) return;
  const button=$("themes-save");button.disabled=true;
  try {const {error}=await supabase.rpc("cvm_set_workspace_themes",{p_workspace:space,p_themes:keys});if(error)throw error;
  if(workspace===space){allowedThemes=keys;themesReady=true;}
  if(resetAll){
    const {data:cs,error:ce}=await supabase.from("campaigns").select("id").eq("workspace",space);
    if(ce)throw ce;
    for(const c of cs||[]){
      const {error:ie}=await supabase.from("content_items").update({enabled:true}).eq("campaign_id",c.id).eq("enabled",false);
      if(ie)throw ie;
      const {error:be}=await supabase.from("email_banners").update({is_active:true}).eq("campaign_id",c.id).eq("is_active",false);
      if(be)throw be;
    }
  }
  if(workspace===space){diagInvalidate();if(selectedCampaign)await loadItems();renderCampaigns();} $("themes-dialog").close();toast("Тематики сохранены");
  }catch(e){$("themes-error").textContent="Не удалось завершить настройку; часть изменений могла сохраниться: "+e.message;if(workspace===space&&selectedCampaign)await loadItems();}finally{button.disabled=false;}
});

// 4b: confirmed per-destination rotation, independent of seasonal list positions.
var rotationBusy=false;
var packageRun=null;
var previewItems=[];
var reportRows=[];
async function loadRotationPreview(){const ids=campaigns.map(c=>c.id);if(!ids.length){previewItems=[];return;}const {data,error}=await supabase.from('content_items').select('*').in('campaign_id',ids).order('sort_order');previewItems=error?[]:data||[];}
function orderedVariants(c,ch,source=previewItems){return source.filter(i=>i.campaign_id===c.id&&i.channel===ch).sort((a,b)=>(a.sort_order??0)-(b.sort_order??0)||String(a.id).localeCompare(String(b.id)));}
function nextVariant(c,ch,source=previewItems){const all=orderedVariants(c,ch,source),eligible=all.filter(i=>i.enabled&&themeAllowed(i));const state=c.rotation_state||{};const latest=[state.ios,state.android].filter(x=>x?.itemId).sort((a,b)=>String(b.at||'').localeCompare(String(a.at||'')))[0];const last=ch==='push'?(state.pendingPush||latest?.itemId):state.email?.itemId;const idx=all.findIndex(i=>i.id===last);return eligible.find(i=>all.indexOf(i)>idx)||eligible[0];}
function rotationPreview(c){const st=c.rotation_state||{};const num=(ch,id)=>orderedVariants(c,ch).find(i=>i.id===id)?.sort_order??'—';return `Push iOS ${num('push',st.ios?.itemId)} / Android ${num('push',st.android?.itemId)} → ${nextVariant(c,'push')?.sort_order??'—'} · Email ${num('email',st.email?.itemId)} → ${nextVariant(c,'email')?.sort_order??'—'}`;}
const reportFields={title:'Заголовок Push',text:'Текст Push',subject:'Тема письма',preheader:'Прехедер',heading:'Заголовок HTML',bannerUrl:'Баннеры'};
const reportChannels={ios:'Push iOS',android:'Push Android',email:'Email'};
function orderedReportKeys(r){
  const keys=Object.keys({...r.before,...r.after});
  if(!['ios','android'].includes(r.channel)) return keys;
  return [...['title','text'].filter(k=>keys.includes(k)),...keys.filter(k=>!['title','text'].includes(k))];
}
function reportMarkup(rows){const e=escapeHtml;const ok=rows.filter(r=>['Сохранено','Без изменений'].includes(r.status)).length,skip=rows.filter(r=>r.status==='Пропущено').length,fail=rows.length-ok-skip;const repaired=rows.filter(r=>r.statusCheck?.recovery==='Исправлено автоматически'&&['Сохранено','Без изменений'].includes(r.status)).length;const pct=ok+fail?Math.round(ok/(ok+fail)*1000)/10:0;return `<div class="report-kpis"><div>Обновлено<strong>${rows.filter(r=>r.status==='Сохранено').length}</strong></div><div>Ошибки<strong>${fail}</strong></div><div>Исправлено автоматически<strong>${repaired}</strong></div><div>Успешность<strong>${ok+fail?pct+'%':'—'}</strong></div></div><progress max="100" value="${pct}"></progress><p class="muted">Без изменений: ${rows.filter(r=>r.status==='Без изменений').length} · Пропущено: ${skip} · Успешность среди попыток</p>`+rows.map(r=>`<article class="report-entry"><header><b>${e(r.campaign)} · ${e(reportChannels[r.channel]||r.channel)}</b><span class="${['Сохранено','Без изменений'].includes(r.status)?'report-ok':'report-other'}">${e(r.status)}</span></header><p>${e(r.category||'')} · Вариант ${e(r.variant??'—')}</p>${r.statusCheck?`<p>Статус до: ${e(r.statusCheck.before||'—')} · После сохранения: ${e(r.statusCheck.first||'—')}${r.statusCheck.intermediate?' · Без параметра: '+e(r.statusCheck.intermediate):''} · Итог: ${e(r.statusCheck.final||'—')}</p><p>${e(r.statusCheck.issue||'')} ${e(r.statusCheck.recovery||'')}</p>`:''}${r.error?`<p>${e(r.error)}</p>`:''}${validTarget(r.url,r.channel==='email'?'email':'push')?`<a href="${e(r.url)}" target="_blank" rel="noopener noreferrer">Открыть ${e(reportChannels[r.channel]||r.channel)} в Mindbox ↗</a>`:''}${orderedReportKeys(r).map(k=>`<h4>${e(reportFields[k]||k)}</h4><div class="report-pair"><div><small>Было · Mindbox</small>${e(r.before?.[k]??'Нет данных')}</div><div><small>${['Сохранено','Без изменений'].includes(r.status)?'Стало · сохранение подтверждено':r.contentSaved?'Стало · ошибка статуса':'Запланировано · не подтверждено'}</small>${e(r.after?.[k]??'Нет данных')}</div></div>`).join('')}</article>`).join('');}
function showReport(){ $('batch-results').innerHTML=reportMarkup(reportRows); }
async function transferOne(tab,url,payload){
 try{const fresh=await readAccess();if(fresh.blocked||!fresh.workspaces.includes(workspace))return {ok:false,error:'Доступ к проекту отозван'};}
 catch{return {ok:false,error:'Не удалось проверить права перед передачей'};}
 return new Promise(resolve=>{let done=false,ack=false;let timer,ackTimer;const finish=r=>{if(done)return;done=true;clearTimeout(timer);clearTimeout(ackTimer);window.removeEventListener('message',listener);resolve(r);};const listener=e=>{if(e.source!==window||e.origin!==location.origin||e.data?.result?.id!==payload.requestId)return;if(e.data.source==='CRM_ROTATION_ACK'){ack=true;clearTimeout(ackTimer);}if(e.data.source==='CRM_ROTATION_RESULT')finish(e.data.result);};window.addEventListener('message',listener);timer=setTimeout(()=>finish({ok:false,error:'Mindbox не подтвердил сохранение за 240 секунд; проверьте вручную'}),240000);ackTimer=setTimeout(()=>{if(!ack)finish({ok:false,error:'Tampermonkey не подтвердил приём задания. Проверьте включение скрипта Tampermonkey и разрешение доступа к сайту.'});},15000);try{const target=new URL(url);if(payload.isolatedJob){target.searchParams.set('crmJob',payload.requestId);target.hash='crmJob='+payload.requestId;}if(!payload.preloaded)tab.location.href=target.href;window.postMessage({...payload,targetUrl:url,source:'CRM_CONTENT_LIBRARY'},location.origin);}catch(e){finish({ok:false,error:e.message});}});}

function validTarget(url,ch){try{const u=new URL(url);return u.protocol==='https:'&&u.hostname==='detmirru.mindbox.ru'&&u.pathname.startsWith('/newmailings/'+(ch==='email'?'email':'mobile-push')+'/');}catch{return false;}}
async function runRotation(manual=null,diagPlan=null){if(!diagPlan)return;if(rotationBusy||deleteBusy)return;$('package-panel').hidden=true;if(!themesReady)return toast('Настройки тематик не загружены');const chosen=new Set(rotationSelection());if(!manual&&!chosen.size)return;if(!manual&&!confirm('Обновить выбранные кампании ('+chosen.size+'): '+workspaces[workspace]+'?'))return;const tab=window.open('about:blank','crmRotationWorker');if(!tab)return toast('Разрешите всплывающие окна');rotationBusy=true;renderCampaigns();const space=workspace,runId=crypto.randomUUID();reportRows=[];$('batch-close').disabled=false;$('batch-download').disabled=true;$('batch-dialog').showModal();$('batch-status').textContent='Подготовка…';let started=false;try{await loadThemeSettings(space);if(!themesReady)throw new Error('Не удалось повторно проверить тематики');const {error:insertError}=await supabase.from('crm_rotation_runs').insert({id:runId,workspace:space});if(insertError)throw insertError;started=true;const {data:cs,error:ce}=await supabase.from('campaigns').select('*').eq('workspace',space);if(ce)throw ce;for(const c of cs){if(!manual&&!chosen.has(c.id))continue;if(manual&&!diagPlan.ids.includes(c.id))continue;if(!manual&&!c.rotation_enabled){reportRows.push({campaign:c.campaign_code,channel:'Все',status:'Пропущено',error:'Кампания отключена'});continue;}const {data:ci,error:ie}=await supabase.from('content_items').select('*').eq('campaign_id',c.id);if(ie)throw ie;const {data:bs,error:be}=await supabase.from('email_banners').select('*').eq('campaign_id',c.id);if(be)throw be;const state={...c.rotation_state};for(const ch of manual?[manual]:['push','email']){const item=manual?Diagnostics.chooseItem(c,ch,ci,allowedThemes,true):nextVariant(c,ch,ci);const urls=ch==='push'?[['ios',c.mindbox_url_ios],['android',c.mindbox_url_android]]:[['email',c.mindbox_url_email]];const banners=[...new Set(bs.filter(b=>b.is_active&&themeAllowed(b)).map(b=>b.url).filter(Boolean))];for(const [dest,url] of urls){const row={campaign:c.campaign_code,category:c.category||c.name||'',url,at:new Date().toISOString(),channel:dest,variant:item?.sort_order??'',status:'Пропущено',error:''};const diagReason=Diagnostics.guard(diagPlan,c,dest,item,bs,allowedThemes,ci);if(diagReason||!item||!validTarget(url,ch)||(ch==='email'&&!banners.length)){row.error=diagReason||'Нет подходящего контента, баннера или корректной ссылки';}else{ $('batch-status').textContent=`${c.campaign_code} · ${dest}`;const payload=ch==='push'?{type:'MINDBox_PUSH_TRANSFER',title:item.title,text:item.body}:{type:'MINDBOX_EMAIL_TRANSFER',subject:item.subject,preheader:item.preheader,heading:item.email_heading,bannerUrl:banners.length===1?banners[0]:'${ChooseRandomText('+banners.map(u=>JSON.stringify(u)).join(',')+')}'};const r=await transferOne(tab,url,{...payload,requestId:crypto.randomUUID(),autoSave:true});Object.assign(row,{status:r.ok?((ch==='email'&&r.unchanged===true)||ch==='push'&&r.before?.title===r.after?.title&&r.before?.text===r.after?.text&&typeof r.before?.title==='string'?'Без изменений':'Сохранено'):'Ошибка / не подтверждено',error:r.error||'',before:r.before||{},after:r.after||{},statusCheck:r.statusCheck||null,contentSaved:r.contentSaved===true});if(!r.ok&&r.contentSaved)row.status='Ошибка статуса';if(r.ok||r.contentSaved===true){state[dest]={itemId:item.id,at:new Date().toISOString()};if(ch==='push')state.pendingPush=state.ios?.itemId===state.android?.itemId?null:item.id;const {error}=await supabase.from('campaigns').update({rotation_state:state}).eq('id',c.id).eq('workspace',space);if(error){row.error='Mindbox сохранён, но состояние CRM не записано: '+error.message;row.status='Частичный успех';reportRows.push(row);showReport();throw new Error(row.error);}}}reportRows.push(row);showReport();const {error:re}=await supabase.from('crm_rotation_runs').update({results:reportRows}).eq('id',runId);if(re)throw re;}}} $('batch-status').textContent='Обновление завершено';}catch(e){$('batch-status').textContent='Остановлено: '+e.message;}finally{try{if(tab&&!tab.closed&&tab.location.href==='about:blank')tab.close();}catch{}if(started)await supabase.from('crm_rotation_runs').update({results:reportRows}).eq('id',runId);rotationBusy=false;renderCampaigns();$('batch-close').disabled=false;$('batch-download').disabled=false;showReport();await loadCampaigns();if(selectedCampaign)await selectCampaign(selectedCampaign.id);}}
$('batch-start').onclick=()=>{if(packageRun){if(!$('batch-dialog').open)$('batch-dialog').showModal();return;}void diagPrepare();};$('batch-close').onclick=()=> $('batch-dialog').close();
function downloadReport(rows,stamp=new Date().toISOString()){const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.json_to_sheet(rows.map(r=>({'Кампания':r.campaign,'Категория':r.category||'','Канал':reportChannels[r.channel]||r.channel,'Вариант':r.variant,'Статус':r.status,'Ошибка':r.error,'Статус до':r.statusCheck?.before||'','Статус после сохранения':r.statusCheck?.first||'','Статус без параметра':r.statusCheck?.intermediate||'','Итоговый статус':r.statusCheck?.final||'','Восстановление':r.statusCheck?.recovery||'','Проблема статуса':r.statusCheck?.issue||'','Mindbox':r.url||'','Дата':r.at||stamp}))), 'Результат');for(const ch of ['Push','Email']){const data=rows.filter(r=>ch==='Email'?r.channel==='email':['ios','android'].includes(r.channel)).flatMap(r=>orderedReportKeys(r).map(k=>({'Кампания':r.campaign,'Канал':reportChannels[r.channel],'Поле':reportFields[k]||k,'Было':r.before?.[k]??'','Стало (подтверждено)':(['Сохранено','Без изменений'].includes(r.status)||r.contentSaved)?r.after?.[k]??'':'','Запланировано (не подтверждено)':(!['Сохранено','Без изменений'].includes(r.status)&&!r.contentSaved)?r.after?.[k]??'':'','Статус':r.status})));XLSX.utils.book_append_sheet(wb,XLSX.utils.json_to_sheet(data),ch);}XLSX.writeFile(wb,'CRM_rotation_'+stamp.slice(0,10)+'.xlsx');}
$('batch-download').onclick=()=>downloadReport(reportRows);
let historyRuns=[],historyCurrent=null;
$('history-open').onclick=async()=>{if(rotationBusy)return;const space=workspace;historyCurrent=null;historyRuns=[];$('history-download').disabled=true;$('history-list').replaceChildren();$('history-detail').textContent='Загрузка…';$('history-dialog').showModal();const {data,error}=await supabase.from('crm_rotation_runs').select('id,created_at,results').eq('workspace',space).order('created_at',{ascending:false}).limit(100);if(error){$('history-detail').textContent=error.message;return;}historyRuns=data||[];$('history-detail').textContent=historyRuns.length?'Выберите запуск':'История пока пуста';for(const run of historyRuns){const b=document.createElement('button');b.className='secondary';b.textContent=new Date(run.created_at).toLocaleString('ru-RU')+' · '+(run.results||[]).length+' каналов';b.onclick=()=>{historyCurrent=run;$('history-detail').innerHTML=reportMarkup(run.results||[]);$('history-download').disabled=false;};$('history-list').append(b);}if(historyRuns.length)$('history-list').firstElementChild.click();};
$('history-download').onclick=()=>{if(historyCurrent)downloadReport(historyCurrent.results||[],historyCurrent.created_at);};

// 5.1: separate tabs, sequential writes inside each package to avoid concurrent editor/storage races.

function packagePlan(){const n=packageRun.ids.length,b=Number($('package-size').value);$('package-plan').textContent=`${n} кампаний · ${Math.ceil(n/b)} пакетов · до ${Math.min(n,b)*3} вкладок за пакет`;}
function preparePackages(diagPlan){if(!diagPlan||diagPlan.space!==workspace)return;if(rotationBusy||deleteBusy||!rotationSelection().length)return;if(!themesReady)return toast('Настройки тематик не загружены');packageRun={diagPlan,ids:diagPlan.ids,space:workspace,id:crypto.randomUUID(),offset:0,tabs:[],started:false,working:false,stop:false};rotationBusy=true;reportRows=[];renderCampaigns();$('batch-results').replaceChildren();$('package-grid').replaceChildren();$('package-panel').hidden=false;$('package-size').disabled=false;$('package-check-label').hidden=true;$('package-check').checked=false;$('package-next').disabled=false;$('package-next').textContent='Начать';$('package-stop').disabled=false;$('package-stop').textContent='Остановить';$('batch-close').disabled=false;$('batch-download').disabled=true;$('batch-status').textContent='Настройка пакетного обновления';$('package-progress').max=packageRun.ids.length;$('package-progress').value=0;packagePlan();$('batch-dialog').showModal();}
$('package-size').onchange=packagePlan;
$('package-check').onchange=()=>{$('package-next').disabled=!$('package-check').checked;};
function closePackageTabs(r){for(const t of r.tabs){try{t.close();}catch{}}r.tabs=[];}
async function finishPackages(message){const r=packageRun;if(!r)return;closePackageTabs(r);packageRun=null;rotationBusy=false;if(r.started)batchSelected.clear();$('package-next').disabled=true;$('package-stop').disabled=true;$('package-check-label').hidden=true;$('batch-status').textContent=message;$('batch-close').disabled=false;$('batch-download').disabled=!reportRows.length;renderCampaigns();showReport();await loadCampaigns();if(selectedCampaign)await selectCampaign(selectedCampaign.id);}
$('package-stop').onclick=()=>{if(!packageRun)return;packageRun.stop=true;$('package-stop').disabled=true;if(!packageRun.working)void finishPackages('Обновление остановлено');else $('batch-status').textContent='Остановка после текущей операции…';};
$('package-next').onclick=async()=>{const r=packageRun;if(!r||r.working)return;if(r.started&&!$('package-check').checked)return;if(r.offset>=r.ids.length){await finishPackages(reportRows.some(x=>!['Сохранено','Без изменений','Пропущено'].includes(x.status))?'Обновление завершено с ошибками':'Обновление завершено');return;}closePackageTabs(r);const size=Number($('package-size').value),ids=r.ids.slice(r.offset,r.offset+size); // open synchronously from click, before awaits
for(let i=0;i<ids.length*3;i++){const c=campaigns.find(x=>x.id===ids[Math.floor(i/3)]),j=i%3,ch=j===2?'email':'push',url=c?.[['mindbox_url_ios','mindbox_url_android','mindbox_url_email'][j]];const dest=['ios','android','email'][j],planned=r.diagPlan.rows.find(x=>x.campaignId===ids[Math.floor(i/3)]&&x.dest===dest);if(!Diagnostics.planAllows(planned,r.diagPlan.skipWarnings)){r.tabs.push(null);continue;}const t=window.open('about:blank','crm51_'+r.id+'_'+r.offset+'_'+i);if(!t){closePackageTabs(r);$('batch-status').textContent='Chrome заблокировал вкладки. Разрешите всплывающие окна для CRM и повторите.';return;}r.tabs.push(t);}
r.jobs=r.tabs.map(()=>crypto.randomUUID());r.working=true;$('package-size').disabled=true;$('package-next').disabled=true;$('package-check-label').hidden=true;$('package-check').checked=false;$('batch-status').textContent=`Пакет ${Math.floor(r.offset/size)+1} из ${Math.ceil(r.ids.length/size)}`;let fatal='';let tabIndex=0;try{await loadThemeSettings(r.space);if(!themesReady)throw new Error('Не удалось повторно проверить тематики');if(!r.started){const {error}=await supabase.from('crm_rotation_runs').insert({id:r.id,workspace:r.space});if(error)throw error;r.started=true;}const {data:cs,error:ce}=await supabase.from('campaigns').select('*').eq('workspace',r.space).in('id',ids);if(ce)throw ce;// Navigate every reserved tab before starting sequential writes.
for(let i=0;i<ids.length;i++){const c=cs.find(x=>x.id===ids[i]);if(!c||!c.rotation_enabled)continue;for(const [j,url,ch] of [[0,c.mindbox_url_ios,'push'],[1,c.mindbox_url_android,'push'],[2,c.mindbox_url_email,'email']]){const planned=r.diagPlan.rows.find(x=>x.campaignId===c.id&&x.dest===['ios','android','email'][j]);if(!r.tabs[i*3+j]||!Diagnostics.planAllows(planned,r.diagPlan.skipWarnings)||String(url||'').trim()!==planned.url||!validTarget(url,ch))continue;const target=new URL(url);target.searchParams.set('crmJob',r.jobs[i*3+j]);target.hash='crmJob='+r.jobs[i*3+j];r.tabs[i*3+j].location.href=target.href;}}
for(const id of ids){if(r.stop)break;const c=cs.find(x=>x.id===id);if(!c||!c.rotation_enabled){for(let j=0;j<3;j++){r.tabs[tabIndex+j]?.close();const dest=['ios','android','email'][j],p=r.diagPlan.rows.find(x=>x.campaignId===id&&x.dest===dest);reportRows.push({campaign:p?.campaignCode||c?.campaign_code||id,channel:dest,url:p?.url||'',status:'Пропущено',error:'Кампания отсутствует или отключена после проверки',at:new Date().toISOString()});}tabIndex+=3;r.offset++;$('package-progress').value=r.offset;showReport();const {error:re}=await supabase.from('crm_rotation_runs').update({results:reportRows}).eq('id',r.id);if(re)throw re;continue;}const {data:ci,error:ie}=await supabase.from('content_items').select('*').eq('campaign_id',id);if(ie)throw ie;const {data:bs,error:be}=await supabase.from('email_banners').select('*').eq('campaign_id',id);if(be)throw be;const state={...c.rotation_state};const banners=[...new Set(bs.filter(b=>b.is_active&&themeAllowed(b)).map(b=>b.url).filter(Boolean))];const push=nextVariant(c,'push',ci),email=nextVariant(c,'email',ci);for(const [dest,url,item] of [['ios',c.mindbox_url_ios,push],['android',c.mindbox_url_android,push],['email',c.mindbox_url_email,email]]){if(r.stop)break;const tab=r.tabs[tabIndex++],ch=dest==='email'?'email':'push';const row={campaign:c.campaign_code,category:c.category||c.name||'',url,at:new Date().toISOString(),channel:dest,variant:item?.sort_order??'',status:'Пропущено',error:''};const diagReason=Diagnostics.guard(r.diagPlan,c,dest,item,bs,allowedThemes,ci);if(diagReason||!item||!validTarget(url,ch)||(ch==='email'&&!banners.length)){row.error=diagReason||'Нет подходящего контента, баннера или ссылки';tab?.close();}else if(!tab){row.status='Ошибка / не подтверждено';row.error='Вкладка не подготовлена; обновите список кампаний и повторите';}else{$('batch-status').textContent=`Пакет · ${c.campaign_code} · ${reportChannels[dest]}`;const payload=ch==='push'?{type:'MINDBox_PUSH_TRANSFER',title:item.title,text:item.body}:{type:'MINDBOX_EMAIL_TRANSFER',subject:item.subject,preheader:item.preheader,heading:item.email_heading,bannerUrl:banners.length===1?banners[0]:'${ChooseRandomText('+banners.map(u=>JSON.stringify(u)).join(',')+')}'};const result=await transferOne(tab,url,{...payload,requestId:r.jobs[tabIndex-1],isolatedJob:true,preloaded:true,autoSave:true});Object.assign(row,{status:result.ok?((ch==='email'&&result.unchanged===true)||ch==='push'&&result.before?.title===result.after?.title&&result.before?.text===result.after?.text&&typeof result.before?.title==='string'?'Без изменений':'Сохранено'):'Ошибка / не подтверждено',error:result.error||'',before:result.before||{},after:result.after||{},statusCheck:result.statusCheck||null});if(!result.ok&&result.contentSaved===true){row.status='Ошибка статуса';row.contentSaved=true;}if(result.ok||result.contentSaved===true){state[dest]={itemId:item.id,at:new Date().toISOString()};if(ch==='push')state.pendingPush=state.ios?.itemId===state.android?.itemId?null:item.id;const {error}=await supabase.from('campaigns').update({rotation_state:state}).eq('id',id).eq('workspace',r.space);if(error){row.status='Частичный успех';row.error='Mindbox сохранён, CRM не записана: '+error.message;fatal=row.error;}}else{if(result.contentSaved===true){row.status='Ошибка статуса';row.contentSaved=true;} /* Ошибка отдельного канала не прерывает пакет. */}}reportRows.push(row);showReport();const {error:re}=await supabase.from('crm_rotation_runs').update({results:reportRows}).eq('id',r.id);if(re)throw re;if(fatal)throw new Error(fatal);}if(!r.stop){r.offset++;$('package-progress').value=r.offset;}}
}catch(e){fatal=e.message||String(e);}finally{r.working=false;for(const t of r.tabs){try{if(t&&!t.closed&&t.location.href==='about:blank')t.close();}catch{}}$('package-grid').textContent=`Обработано кампаний: ${r.offset} из ${r.ids.length}`;$('batch-download').disabled=!reportRows.length;r.terminal=Boolean(fatal||r.stop||r.offset>=r.ids.length);if(fatal||r.stop){$('batch-status').textContent=fatal?'Остановлено: '+fatal:'Остановлено. Проверьте открытые вкладки.';$('package-next').disabled=true;$('package-stop').disabled=false;$('package-stop').textContent='Завершить и закрыть вкладки';return;}$('batch-status').textContent=reportRows.some(x=>!['Сохранено','Без изменений','Пропущено'].includes(x.status))?'Пакет обработан с ошибками. Проверьте открытые вкладки Mindbox.':'Пакет обработан. Проверьте открытые вкладки Mindbox.';$('package-check-label').hidden=false;$('package-next').textContent=r.offset>=r.ids.length?'Завершить':'Продолжить';}}

// Closing the view does not cancel a running package.
function dismissBatch(){const r=packageRun;const d=$('batch-dialog');if(d.open)d.close();if(r&&!r.working&&(!r.started||r.terminal)){void finishPackages(!r.started?'Настройка отменена':$('batch-status').textContent);return;}if(r)toast('Окно скрыто. Ход обновления можно открыть снова.');}
$('batch-close').onclick=dismissBatch;$('batch-cross').onclick=dismissBatch;
for(const id of ['history-dialog','batch-dialog']){const d=$(id);d.addEventListener('click',e=>{if(e.target!==d)return;const b=d.getBoundingClientRect();if(e.clientX>=b.left&&e.clientX<=b.right&&e.clientY>=b.top&&e.clientY<=b.bottom)return;if(id==='batch-dialog')void dismissBatch();else d.close();});}
$('batch-dialog').addEventListener('cancel',e=>{e.preventDefault();void dismissBatch();});

// Campaign removal: one database statement, scoped to workspace and UUIDs.
let actionCampaignId=null, deletion=null;
function openCampaignActions(id){
 if(rotationBusy||deleteBusy)return;
 const c=campaigns.find(x=>x.id===id);if(!c)return;
 actionCampaignId=id;$("campaign-actions-title").textContent=`Кампания ${c.campaign_code} · ${c.name||"Без названия"}`;
 $("campaign-actions-dialog").showModal();
}
$("campaign-action-edit").onclick=()=>{const c=campaigns.find(x=>x.id===actionCampaignId);$("campaign-actions-dialog").close();if(c)openCampaignEditor(c);};
$("campaign-action-delete").onclick=()=>{$("campaign-actions-dialog").close();void prepareDeletion([actionCampaignId]);};
$("delete-selected").onclick=()=>void prepareDeletion([...batchSelected]);
async function prepareDeletion(ids){
 if(rotationBusy||deleteBusy)return;
 const space=workspace, targets=campaigns.filter(c=>ids.includes(c.id));if(!targets.length)return;
 const d=$("delete-campaign-dialog");deletion={space,ids:targets.map(c=>c.id),ready:false};const job=deletion;
 $("delete-title").textContent=targets.length===1?`Удалить кампанию №${targets[0].campaign_code}?`:`Удалить кампании (${targets.length})?`;
 $("delete-space").textContent=workspaces[space];$("delete-list").replaceChildren();
 for(const c of targets){const li=document.createElement("li");li.textContent=`${c.campaign_code} · ${c.name||"Без названия"}`;$("delete-list").append(li);}
 $("delete-summary").textContent="Проверяем связанные данные…";$("delete-error").textContent="";$("delete-confirm").disabled=true;$("delete-ack").checked=false;$("delete-word").value="";$("delete-word-label").hidden=targets.length===1&&targets.length!==campaigns.length;d.showModal();
 try{
 const counts=[0,0,0];for(let i=0;i<job.ids.length;i+=50){const part=job.ids.slice(i,i+50);const results=await Promise.all([supabase.from("content_items").select("id",{count:"exact",head:true}).in("campaign_id",part).eq("channel","push"),supabase.from("content_items").select("id",{count:"exact",head:true}).in("campaign_id",part).eq("channel","email"),supabase.from("email_banners").select("id",{count:"exact",head:true}).in("campaign_id",part)]);results.forEach((r,j)=>{if(r.error||r.count===null)throw new Error(r.error?.message||"Нет данных о количестве");counts[j]+=r.count;});}
 if(deletion!==job||!d.open)return;$("delete-summary").textContent=`Push: ${counts[0]} · Email: ${counts[1]} · Баннеры: ${counts[2]}`;job.ready=true;updateDeleteConfirm();
 }catch(e){if(deletion===job&&d.open)$("delete-error").textContent="Не удалось проверить данные: "+e.message;}
}
function updateDeleteConfirm(){ $("delete-confirm").disabled=deleteBusy||rotationBusy||!deletion?.ready||!$("delete-ack").checked||(!$("delete-word-label").hidden&&$("delete-word").value.trim()!=="УДАЛИТЬ"); }
$("delete-ack").onchange=updateDeleteConfirm;$("delete-word").oninput=updateDeleteConfirm;
$("delete-cancel").onclick=()=>{if(!deleteBusy)$("delete-campaign-dialog").close();};
$("delete-campaign-dialog").addEventListener("cancel",e=>{if(deleteBusy)e.preventDefault();});
$("delete-campaign-dialog").addEventListener("close",()=>{deletion=null;});
$("delete-confirm").onclick=async()=>{
 if($("delete-confirm").disabled||rotationBusy||deleteBusy||!deletion||deletion.space!==workspace)return;
 const job=deletion;deleteBusy=true;updateDeleteConfirm();$("delete-cancel").disabled=true;$("delete-error").textContent="";
 try{
 const {data,error}=await supabase.from("campaigns").delete().eq("workspace",job.space).in("id",job.ids).select("id");if(error)throw error;
 const removed=new Set((data||[]).map(x=>x.id));
 campaigns=campaigns.filter(c=>!removed.has(c.id));for(const id of removed){batchSelected.delete(id);numberFilter?.delete(id);numberDraft.delete(id);}
 if(removed.has(selectedCampaign?.id)){selectedCampaign=null;items=[];emailBanners=[];$("campaign-detail").classList.add("hidden");$("empty-selection").classList.remove("hidden");}
 updateNumberFilterButton();renderCampaigns();await loadCampaigns();
 if(removed.size!==job.ids.length){$("delete-error").textContent=`Удалено: ${removed.size} из ${job.ids.length}. Остальные не подтверждены (права доступа или записи уже отсутствуют). Закройте окно и проверьте список.`;job.ready=false;return;}
 $("delete-campaign-dialog").close();toast(`Удалено кампаний: ${removed.size}`);
 }catch(e){job.ready=false;$("delete-error").textContent="Удаление не подтверждено: "+e.message+". Закройте окно и обновите список перед повтором.";}
 finally{deleteBusy=false;$("delete-cancel").disabled=false;renderCampaigns();updateDeleteConfirm();}
};


// CVM Hub 5.3.0 — read-only diagnostics & rotation preflight.
const diagStatusText={ready:'Без ошибок',warning:'Предупреждения',error:'Ошибки',info:'Информация',skip:'Не настроен'};
const diagStateNames={ready:'Готов',warning:'Предупреждение',error:'Ошибка',skip:'Не настроен'};
let diagResults=[],diagSnapshot=null,diagSequence=0,diagPreflightSeq=0,diagPending=null;
const diagBadgeCache=new Map();
const diagSettingKeys=Object.keys(Diagnostics.defaults);
function diagSettingsKey(){return 'cvm-diagnostics-5.3:'+String(currentUser?.id||'local');}
function diagGetSettings(){try{return Diagnostics.normalizeSettings(JSON.parse(localStorage.getItem(diagSettingsKey())||'{}'));}catch{return {...Diagnostics.defaults};}}
function diagWriteSettings(value){try{localStorage.setItem(diagSettingsKey(),JSON.stringify(value));}catch{toast('Настройки браузера недоступны.');}}
function diagSetSettingsUI(value){for(const k of diagSettingKeys){const el=$('diag-opt-'+k);if(el.type==='checkbox')el.checked=value[k];else el.value=value[k];}}
function diagGetSettingsUI(){
  const raw={};for(const k of diagSettingKeys){const el=$('diag-opt-'+k);if(el.type!=='checkbox'&&!el.checkValidity()){el.reportValidity();return null;}raw[k]=el.type==='checkbox'?el.checked:Number(el.value);}
  return Diagnostics.normalizeSettings(raw);
}
function diagBadge(c){
  const v=diagBadgeCache.get(c.id);if(!v)return '';
  return '<span class="diag-list-badge" data-state="'+v.status+'" title="Последняя диагностика: '+escapeHtml(new Date(v.at).toLocaleString('ru-RU'))+'. Проверьте повторно после изменений.">'+(v.status==='ready'?'✓':v.status==='error'?'●':'▲')+' '+escapeHtml(diagStatusText[v.status])+'</span>';
}
function diagInvalidate(id){
  if(id)diagBadgeCache.delete(id);else diagBadgeCache.clear();
  document.querySelectorAll('.campaign-row').forEach(row=>{if(!id||row.dataset.id===id)row.querySelector('.diag-list-badge')?.remove();});
}
function diagCloseMobileMenu(){
  $('app').classList.remove('mobile-menu-open','mobile-actions-open');
  $('mobile-menu').setAttribute('aria-expanded','false');$('mobile-actions').setAttribute('aria-expanded','false');
}
async function diagFetchPaged(table,filter){
  const rows=[];
  for(let offset=0;;offset+=500){
    const base=filter(supabase.from(table).select('*')).order('id').range(offset,offset+499);
    const {data,error}=await base;
    if(error)throw new Error(table+': '+error.message);
    if(!Array.isArray(data))throw new Error('Нет данных: '+table);
    rows.push(...data);if(data.length<500)return rows;
  }
}
async function diagFetchChildren(table,ids){
  const all=[];
  for(let index=0;index<ids.length;index+=50)all.push(...await diagFetchPaged(table,q=>q.in('campaign_id',ids.slice(index,index+50))));
  return all;
}
async function diagLoadData(space,ids,all=false,progress=()=>{}){
  progress('Загружаем кампании…');
  const cs=await diagFetchPaged('campaigns',q=>all?q:q.eq('workspace',space));
  const selected=ids?new Set(ids):null;
  const filtered=cs.filter(c=>!selected||selected.has(c.id));
  const keys=filtered.map(c=>c.id);
  if(ids&&filtered.length!==new Set(ids).size)throw new Error('Список кампаний изменился. Обновите страницу или повторите выбор.');
  progress('Загружаем Push, Email и баннеры…');
  const [ci,bs,settingResult]=await Promise.all([
    diagFetchChildren('content_items',keys),diagFetchChildren('email_banners',keys),
    supabase.rpc('cvm_get_workspace_themes')
  ]);
  if(settingResult.error)throw new Error('Не удалось получить настройки тематик: '+settingResult.error.message);
  const themeByWorkspace=Object.fromEntries(Object.keys(workspaces).map(k=>[k,Array.isArray(settingResult.data?.[k])?settingResult.data[k]:null]));
  return {cs:filtered,ci,bs,themeByWorkspace};
}
function diagCountMarkup(counts,kind='campaign'){
  const items=kind==='campaign'?
    [['all','Проверено',counts.all],['ready','Без ошибок',counts.ready],['warning','Предупреждения',counts.warning],['error','Ошибки',counts.error]]:
    [['all','Каналы',counts.all],['ready','Готовы',counts.ready],['warning','Предупреждения',counts.warning],['error','Ошибки',counts.error]];
  return items.map(([state,label,n])=>kind==='campaign'?'<button type="button" class="diag-kpi" data-filter-state="'+state+'" data-state="'+state+'"><strong>'+n+'</strong><span>'+label+'</span></button>':'<div class="diag-kpi" data-state="'+state+'"><strong>'+n+'</strong><span>'+label+'</span></div>').join('');
}
function diagIssueMarkup(x,clickable=true){
  return '<article class="diag-issue" data-state="'+x.severity+'"><span class="diag-caption">'+escapeHtml(Diagnostics.destinationNames[x.channel]||x.channel)+(x.variant!=null?' · вариант '+escapeHtml(x.variant):'')+(x.inactive?' · не участвует сейчас':'')+'</span><strong>'+escapeHtml(x.message)+'</strong><p>'+escapeHtml(x.action)+'</p>'+(clickable?'<button type="button" class="secondary diag-fix" data-kind="'+escapeHtml(x.kind||'campaign')+'" data-channel="'+escapeHtml(x.channel)+'" data-record="'+escapeHtml(x.recordId||'')+'">'+(x.kind==='item'?'Открыть вариант':x.kind==='banner'?'Открыть баннеры':x.kind==='channel'?'Открыть канал':'Настройки кампании')+'</button>':'')+'</article>';
}
function diagMatchesChannel(x,value){
  return value==='all'||(value==='push'&&['push','ios','android'].includes(x.channel))||(value==='email'&&['email','banner'].includes(x.channel))||(value==='campaign'&&x.channel==='all');
}
function diagRenderResults(){
  if(!diagSnapshot)return;
  const state=$('diag-status').value,channel=$('diag-channel').value,search=$('diag-search').value.trim().toLowerCase().replace(/ё/g,'е');
  const matches=diagResults.map(r=>({...r,shown:r.issues.filter(x=>diagMatchesChannel(x,channel))})).filter(r=>{
    const st=channel==='all'?r.status:Diagnostics.summarize(r.shown);
    if(channel!=='all'&&!r.shown.length)return false;
    if(state==='problem'&&st==='ready'||state!=='all'&&state!=='problem'&&st!==state)return false;
    return !search||[campaignSearchText(r.campaign),workspaces[r.campaign.workspace],...r.shown.map(x=>x.message+' '+x.action)].join(' ').toLowerCase().replace(/ё/g,'е').includes(search);
  }).sort((a,b)=>({error:0,warning:1,ready:2}[a.status]-{error:0,warning:1,ready:2}[b.status])||String(a.campaign.campaign_code).localeCompare(String(b.campaign.campaign_code),'ru',{numeric:true}));
  $('diag-results').innerHTML=matches.length?matches.map(r=>{
    const c=r.campaign,errors=r.shown.filter(i=>i.severity==='error').length,warnings=r.shown.filter(i=>i.severity==='warning').length;
    const state=Diagnostics.summarize(r.shown);
    return '<details class="diag-result" data-campaign="'+escapeHtml(c.id)+'"><summary><div class="diag-result-main"><strong>№ '+escapeHtml(c.campaign_code)+' · '+escapeHtml(c.name||c.category||'Без названия')+'</strong><span class="diag-caption">'+escapeHtml(workspaces[c.workspace]||c.workspace)+' · '+(c.rotation_enabled?'Активна':'Неактивна')+' · '+r.counts.push+' Push / '+r.counts.email+' Email / '+r.counts.banners+' баннеров</span><span class="diag-caption">Ошибки: '+errors+' · Предупреждения: '+warnings+'</span></div><span class="diag-pill" data-state="'+state+'">'+diagStatusText[state]+'</span></summary><div class="diag-issue-list"><button type="button" class="secondary diag-result-open">Открыть кампанию</button>'+ (r.shown.length?r.shown.map(x=>diagIssueMarkup(x)).join(''):'<p class="muted">Проблем не найдено по выбранным правилам.</p>')+'</div></details>';
  }).join(''):'<div class="empty-state">Кампании по выбранному фильтру не найдены.</div>';
  diagAddLinks();
}
function routeAllowed(k){return canUse(k);}
// Stable links use database IDs, never the displayed variant number or credentials.
let diagReturn=null, diagNavigating=false, diagRefreshToken=0;
function diagLink(c,kind='',channel='',record=''){
 const url=new URL(location.pathname,location.origin);
 url.searchParams.set('project',c.workspace);
 url.searchParams.set('campaign',c.id);
 if(kind)url.searchParams.set('view',kind);
 if(channel)url.searchParams.set('channel',channel);
 if(record)url.searchParams.set('record',record);
 return url.href;
}
function diagAddLinks(){
 for(const b of $('diag-results').querySelectorAll('button.diag-fix,button.diag-result-open')){
  const id=b.closest('[data-campaign]').dataset.campaign;
  const c=diagResults.find(r=>String(r.campaign.id)===id)?.campaign;if(!c)continue;
  const a=document.createElement('a');a.className='diag-new-tab';a.target='_blank';a.rel='noopener noreferrer';
  a.href=diagLink(c,b.dataset.kind,b.dataset.channel,b.dataset.record);
  a.textContent='В новой вкладке ↗';a.setAttribute('aria-label',b.textContent+' № '+c.campaign_code+' в новой вкладке');
  const group=document.createElement('div');group.className='diag-links';b.before(group);group.append(b,a);
 }
}
function rememberResults(){
 const d=$('diagnostics-dialog'),list=[...$('diag-results').querySelectorAll('details[data-campaign]')];
 const top=d.getBoundingClientRect().top;
 const first=list.find(x=>x.getBoundingClientRect().bottom>top+12);
 return {y:d.scrollTop,open:list.filter(x=>x.open).map(x=>x.dataset.campaign),anchor:first?.dataset.campaign,delta:first?first.getBoundingClientRect().top-top:0};
}
function restoreResults(saved){
 const d=$('diagnostics-dialog');if(!d.open)return;
 const list=[...$('diag-results').querySelectorAll('details[data-campaign]')];
 list.forEach(x=>x.open=saved.open.includes(x.dataset.campaign));
 const anchor=list.find(x=>x.dataset.campaign===saved.anchor);
 d.scrollTop=saved.y;
 if(anchor)d.scrollTop+=anchor.getBoundingClientRect().top-d.getBoundingClientRect().top-saved.delta;
}
async function recheckResults(){
 const d=$('diagnostics-dialog'),snap=diagSnapshot,token=++diagRefreshToken;
 if(!d.open||!snap)return;
 const ids=['one','selected'].includes(snap.scope)?diagResults.map(r=>r.campaign.id):null;
 try{
  const data=await diagLoadData(snap.space,ids,snap.scope==='all');
  if(!d.open||snap!==diagSnapshot||token!==diagRefreshToken)return;
  const position=rememberResults();
  diagResults=Diagnostics.scanAll(data.cs,data.ci,data.bs,data.themeByWorkspace,snap.settings);
  snap.at=new Date().toISOString();
  const counts={all:diagResults.length,ready:0,warning:0,error:0};
  for(const r of diagResults){counts[r.status]++;diagBadgeCache.set(r.campaign.id,{status:r.status,at:snap.at});}
  $('diag-stats').innerHTML=diagCountMarkup(counts);
  $('diag-progress-label').textContent='Проверено: '+counts.all+' кампаний · '+data.ci.length+' вариантов · '+data.bs.length+' баннеров · '+new Date(snap.at).toLocaleString('ru-RU');
  $('diag-export').disabled=!counts.all;
  diagRenderResults();restoreResults(position);renderCampaigns();
 }catch(e){if(d.open&&snap===diagSnapshot&&token===diagRefreshToken)$('diag-progress-label').textContent='Показаны прежние результаты. Обновить не удалось. '+e.message;}
}
function returnToResults(){
 const saved=diagReturn;diagReturn=null;$('diag-return').hidden=true;
 if(!saved||!diagSnapshot)return;
 const d=$('diagnostics-dialog');if(!d.open)d.showModal();
 restoreResults(saved);void recheckResults();
}
$('diag-back').onclick=returnToResults;
$('diag-dismiss').onclick=()=>{diagReturn=null;$('diag-return').hidden=true;};
$('mobile-back').addEventListener('click',()=>{if(diagReturn)returnToResults();});
for(const key of ['item-dialog','campaign-dialog']){
 $(key).addEventListener('close',()=>{if(diagReturn)returnToResults();});
}
function signalEdit(){
 try{localStorage.setItem('cvm-hub-edited',crypto.randomUUID());}catch{}
}
window.addEventListener('storage',e=>{if(e.key==='cvm-hub-edited'&&$('diagnostics-dialog').open)void recheckResults();});
async function openHubRoute(id,space,kind='',channel='',record='',fromResults=false){
 if(rotationBusy||deleteBusy||diagNavigating)return;
 if(!Object.hasOwn(workspaces,space)||!routeAllowed(space))return toast('Нет доступа к проекту.');
 diagNavigating=true;
 const modal=kind==='item'||kind==='campaign';
 try{
  if(fromResults){
   diagReturn=rememberResults();
   if(!modal)$('diagnostics-dialog').close();
  }
  diagCloseMobileMenu();
  if(space!==workspace)await switchWorkspace(space);
  if(workspace!==space||!campaigns.some(c=>c.id===id))throw Error('Кампания недоступна или удалена.');
  items=[];emailBanners=[];await selectCampaign(id);
  if(selectedCampaign?.id!==id||workspace!==space)throw Error('Выбор кампании изменился.');
  if(window.innerWidth<900){$('app').classList.add('mobile-detail');$('mobile-actions').style.visibility='hidden';window.scrollTo(0,0);}
  if(fromResults&&!modal)$('diag-return').hidden=false;
  if(kind==='campaign'){openCampaignEditor(selectedCampaign);return;}
  if(kind==='item'){
   const item=items.find(i=>i.id===record&&i.campaign_id===id);
   if(!item||!['push','email'].includes(item.channel))throw Error('Вариант недоступен или удалён.');
   document.querySelector('.tab[data-channel="'+item.channel+'"]')?.click();openItemEditor(item.id);return;
  }
  if(kind==='banner'||kind==='channel'){
   const ch=kind==='banner'||channel==='email'?'email':'push';
   document.querySelector('.tab[data-channel="'+ch+'"]')?.click();
   if(kind==='banner'){
    const input=[...document.querySelectorAll('[data-banner-active]')].find(x=>x.dataset.bannerActive===record);
    (input?.closest('.email-banner-row')||$('email-banners-list')).scrollIntoView({block:'center'});
   }
  }
 }catch(e){
  if(fromResults&&diagReturn){returnToResults();$('diag-progress-label').textContent=e.message;}else toast(e.message);
 }finally{diagNavigating=false;}
}
async function routeAfterLogin(){
 const q=new URLSearchParams(location.search);
 if(!q.has('campaign')||!q.has('project'))return;
 const view=q.get('view')||'';
 if(!['','item','campaign','channel','banner'].includes(view))return;
 await openHubRoute(q.get('campaign'),q.get('project'),view,q.get('channel')||'',q.get('record')||'');
}
function diagGoToCampaign(id,kind='',channel='',record=''){
 const c=diagResults.find(r=>r.campaign.id===id)?.campaign;
 if(c)return openHubRoute(id,c.workspace,kind,channel,record,true);
}
$('diag-results').addEventListener('click',e=>{
  const button=e.target.closest('button.diag-fix,button.diag-result-open');if(!button)return;
  const id=button.closest('[data-campaign]')?.dataset.campaign;if(id)void diagGoToCampaign(id,button.dataset.kind,button.dataset.channel,button.dataset.record);
});
for(const id of ['diag-search','diag-status','diag-channel'])$(id).addEventListener(id==='diag-search'?'input':'change',diagRenderResults);
$('diag-stats').addEventListener('click',e=>{const b=e.target.closest('[data-filter-state]');if(!b)return;$('diag-status').value=b.dataset.filterState;diagRenderResults();});
async function diagScan(){
  const d=$('diagnostics-dialog');if(!d.open)return;
  const scope=$('diag-scope').value,baseSpace=workspace,scan=++diagSequence;
  const ids=scope==='one'?(selectedCampaign?[selectedCampaign.id]:[]):scope==='selected'?[...batchSelected]:null;
  diagResults=[];diagSnapshot=null;$('diag-results').replaceChildren();$('diag-stats').hidden=true;$('diag-results-toolbar').hidden=true;$('diag-export').disabled=true;
  if(ids&&!ids.length){$('diag-progress-label').textContent='Нет выбранных кампаний. Выберите кампанию или измените область проверки.';return;}
  $('diag-scan').disabled=true;$('diag-scope').disabled=true;$('diag-progress').hidden=false;
  const progress=t=>{if(scan===diagSequence&&d.open)$('diag-progress-label').textContent=t;};
  try{
    const settings=diagGetSettings(),data=await diagLoadData(baseSpace,ids,scope==='all',progress);
    if(scan!==diagSequence||!d.open)return;
    const results=Diagnostics.scanAll(data.cs,data.ci,data.bs,data.themeByWorkspace,settings);
    diagResults=results;diagSnapshot={at:new Date().toISOString(),scope,space:baseSpace,settings};
    for(const r of results)diagBadgeCache.set(r.campaign.id,{status:r.status,at:diagSnapshot.at});
    renderCampaigns();
    const counts={all:results.length,ready:0,warning:0,error:0};results.forEach(r=>counts[r.status]++);
    $('diag-stats').innerHTML=diagCountMarkup(counts);$('diag-stats').hidden=false;$('diag-results-toolbar').hidden=false;$('diag-export').disabled=!results.length;
    $('diag-status').value='all';$('diag-channel').value='all';$('diag-search').value='';
    progress('Проверено: '+results.length+' кампаний · '+data.ci.length+' вариантов · '+data.bs.length+' баннеров · '+new Date(diagSnapshot.at).toLocaleString('ru-RU'));
    diagRenderResults();
  }catch(e){if(scan===diagSequence&&d.open)progress('Проверка не завершена: '+(e.message||String(e)));}
  finally{if(scan===diagSequence){$('diag-progress').hidden=true;$('diag-scan').disabled=false;$('diag-scope').disabled=false;}}
}
function diagOpen(scope='workspace'){
  diagReturn=null;$('diag-return').hidden=true;
  if(rotationBusy||deleteBusy)return toast('Дождитесь окончания операции.');
  diagCloseMobileMenu();$('diag-scope').value=scope;
  $('diag-settings').hidden=true;$('diag-settings-toggle').setAttribute('aria-expanded','false');
  diagSetSettingsUI(diagGetSettings());$('diagnostics-dialog').showModal();void diagScan();
}
$('diagnostics-open').onclick=()=>diagOpen();
$('diag-one').onclick=()=>diagOpen('one');
$('diag-scan').onclick=()=>void diagScan();
$('diag-scope').onchange=()=>void diagScan();
$('diagnostics-dialog').addEventListener('close',()=>{++diagSequence;$('diag-scan').disabled=false;$('diag-scope').disabled=false;$('diag-progress').hidden=true;});
$('diag-settings-toggle').onclick=()=>{const show=$('diag-settings').hidden;$('diag-settings').hidden=!show;$('diag-settings-toggle').setAttribute('aria-expanded',String(show));};
$('diag-settings-save').onclick=()=>{const s=diagGetSettingsUI();if(!s)return;diagWriteSettings(s);diagInvalidate();$('diag-settings').hidden=true;$('diag-settings-toggle').setAttribute('aria-expanded','false');void diagScan();};
$('diag-settings-reset').onclick=()=>{diagSetSettingsUI(Diagnostics.defaults);};
$('diag-export').onclick=()=>{
  if(!diagSnapshot||!diagResults.length)return;
  if(!window.XLSX)return toast('Не загрузилась библиотека Excel.');
  const head=r=>({'Пространство':workspaces[r.campaign.workspace]||r.campaign.workspace,'Кампания':String(r.campaign.campaign_code),'Категория':r.campaign.name||r.campaign.category||''});
  const cs=diagResults.map(r=>({...head(r),'Ротация':r.campaign.rotation_enabled?'Да':'Нет','Статус':diagStatusText[r.status],'Ошибки':r.issues.filter(x=>x.severity==='error').length,'Предупреждения':r.issues.filter(x=>x.severity==='warning').length,'Push':r.counts.push,'Email':r.counts.email,'Баннеры':r.counts.banners}));
  const problems=diagResults.flatMap(r=>r.issues.map(x=>({...head(r),'Серьёзность':diagStatusText[x.severity]||x.severity,'Канал':Diagnostics.destinationNames[x.channel]||x.channel,'Вариант':x.variant??'','Поле':x.field||'','Проблема':x.message,'Рекомендация':x.action,'Не участвует сейчас':x.inactive?'Да':'Нет'})));
  const wb=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb,makeWorkbookSheet(cs,'Кампании',[20,18,40,12,24,12,18,10,10,10]),'Кампании');
  XLSX.utils.book_append_sheet(wb,makeWorkbookSheet(problems.length?problems:[{'Проблема':'Проблем не найдено'}],'Диагностика',[20,18,40,22,18,12,24,65,75,18]),'Диагностика');
  XLSX.utils.book_append_sheet(wb,makeWorkbookSheet([{'Дата':diagSnapshot.at,'Область':diagSnapshot.scope,'Пространство':diagSnapshot.space,'Правила':JSON.stringify(diagSnapshot.settings),'Примечание':'Проверка базы CVM Hub, не фактического статуса Mindbox.'}],'Проверка',[28,18,18,60,65]),'Проверка');
  XLSX.writeFile(wb,'CVM_Hub_Diagnostics_'+diagSnapshot.at.slice(0,10)+'.xlsx');
};
function diagRenderPreflight(){
  const p=diagPending;if(!p)return;
  p.skipWarnings=$('diag-skip-warnings').checked;
  const counts={all:p.rows.length,ready:0,warning:0,error:0,skip:0};
  p.rows.forEach(r=>counts[r.status]++);
  const permitted=p.rows.filter(r=>Diagnostics.planAllows(r,p.skipWarnings)).length;
  $('diag-preflight-stats').innerHTML=diagCountMarkup(counts,'target');$('diag-preflight-stats').hidden=false;
  $('diag-skip-warnings-label').hidden=!counts.warning;
  $('diag-preflight-state').textContent=permitted?'К обновлению: '+permitted+' из '+counts.all+' каналов. Не настроено: '+counts.skip+'.':'Нет каналов, готовых к обновлению. Исправьте ошибки или проверьте настройки.';
  $('diag-preflight-go').disabled=!permitted;
  $('diag-preflight-go').textContent=permitted?'Продолжить · '+permitted+' каналов':'Продолжить';
  const grouped=new Map();
  for(const row of p.rows){if(!grouped.has(row.campaignId))grouped.set(row.campaignId,[]);grouped.get(row.campaignId).push(row);}
  $('diag-preflight-results').innerHTML=[...grouped.values()].map(rows=>{
    const ready=rows.filter(r=>Diagnostics.planAllows(r,p.skipWarnings)).length;
    const status=rows.some(r=>r.status==='error')?'error':rows.some(r=>r.status==='warning')?'warning':ready?'ready':'skip';
    return '<details class="diag-result"><summary><div class="diag-result-main"><strong>Кампания № '+escapeHtml(rows[0].campaignCode)+'</strong><span class="diag-caption">'+ready+' из '+rows.length+' каналов к обновлению</span></div><span class="diag-pill" data-state="'+status+'">'+(status==='skip'?'Нет настроенных каналов':diagStatusText[status])+'</span></summary><div class="diag-issue-list">'+rows.map(r=>'<div class="diag-issue" data-state="'+(r.status==='skip'?'info':r.status)+'"><strong>'+escapeHtml(Diagnostics.destinationNames[r.dest])+' · '+diagStateNames[r.status]+(r.variant!=null?' · вариант '+escapeHtml(r.variant):'')+'</strong>'+(r.issues.map(i=>'<p>'+escapeHtml(i.message)+' — '+escapeHtml(i.action)+'</p>').join('')||'<p>Проверки пройдены.</p>')+'</div>').join('')+'</div></details>';
  }).join('');
}
$('diag-skip-warnings').onchange=diagRenderPreflight;
async function diagPrepare(manual=null){
  if(rotationBusy||deleteBusy||$('diag-preflight-dialog').open)return;
  if(!themesReady)return toast('Настройки тематик не загружены.');
  const ids=manual?(selectedCampaign?[selectedCampaign.id]:[]):rotationSelection();if(!ids.length)return;
  const space=workspace,seq=++diagPreflightSeq,d=$('diag-preflight-dialog');
  diagPending=null;$('diag-preflight-go').disabled=true;$('diag-preflight-results').replaceChildren();$('diag-preflight-stats').hidden=true;$('diag-skip-warnings-label').hidden=true;$('diag-skip-warnings').checked=false;
  $('diag-preflight-subtitle').textContent=workspaces[space]+' · '+ids.length+' кампаний'+(manual?' · '+(manual==='push'?'Push':'Email'):' · пакетное обновление');
  $('diag-preflight-state').textContent='Проверяем актуальный контент…';$('diag-preflight-progress').hidden=false;d.showModal();
  const progress=t=>{if(seq===diagPreflightSeq&&d.open)$('diag-preflight-state').textContent=t;};
  try{
    const settings=diagGetSettings(),data=await diagLoadData(space,ids,false,progress);
    if(seq!==diagPreflightSeq||!d.open||workspace!==space)return;
    // Keep the live theme settings in sync with what was just read from the database.
    allowedThemes=data.themeByWorkspace[space];themesReady=true;
    const rows=Diagnostics.preflight(data.cs,data.ci,data.bs,allowedThemes,settings,manual);
    diagPending={space,ids,manual,settings,rows,skipWarnings:false};
    diagRenderPreflight();
  }catch(e){progress('Проверка не завершена: '+(e.message||String(e)));}
  finally{if(seq===diagPreflightSeq)$('diag-preflight-progress').hidden=true;}
}
$('diag-preflight-dialog').addEventListener('close',()=>{++diagPreflightSeq;diagPending=null;});
$('diag-preflight-go').onclick=()=>{
  const plan=diagPending;
  if(!plan||plan.space!==workspace||rotationBusy||deleteBusy||!plan.rows.some(r=>Diagnostics.planAllows(r,plan.skipWarnings)))return;
  diagPending=null;$('diag-preflight-dialog').close();
  // Keep the original browser gesture for opening popup windows.
  if(plan.manual)void runRotation(plan.manual,plan);else preparePackages(plan);
};

// Access always starts empty. Database policies decide access independently.
let access=null, adminUsers=[], editing=null, adminBusy=false, confirmation=null;
const roleNames={owner:'Владелец',admin:'Администратор',member:'Пользователь',none:'Без доступа'};
const canAdmin=()=>access&&!access.blocked&&['owner','admin'].includes(access.role);
const canUse=k=>!!access&&!access.blocked&&Object.hasOwn(workspaces,k)&&access.workspaces.includes(k);
async function readAccess(){
 const {data,error}=await supabase.rpc('cvm_my_access');
 if(error||!Array.isArray(data?.workspaces))throw Error('Не удалось проверить доступ. Проверьте подключение и установку SQL 5.4.0.');
 return data;
}
async function enterHub(user){
 try{
  access=await readAccess();
  if(access.blocked||!Object.keys(workspaces).some(canUse)){
   const message=access.blocked?'Доступ к CVM Hub заблокирован.':'Доступ ещё не назначен. Обратитесь к администратору.';
   await supabase.auth.signOut({scope:'local'});throw Error(message);
  }
  workspace=Object.keys(workspaces).find(canUse);
  document.querySelectorAll('[data-workspace]').forEach(b=>{b.hidden=!canUse(b.dataset.workspace);b.classList.toggle('active',b.dataset.workspace===workspace)});
  $('workspace-heading').textContent=workspaces[workspace];
  $('admin-open').hidden=!canAdmin();
  $('access-role').hidden=false;$('access-role').textContent=roleNames[access.role];
  $('export-all-workspaces').textContent='↑ Экспорт доступных проектов';
  const opt=$('diag-scope').querySelector('option[value="all"]');if(opt)opt.textContent='Все доступные пространства';
  setLoggedIn(user);$('password').value='';await loadCampaigns();await routeAfterLogin();
 }catch(e){$('login-error').textContent=e.message;}
}
let checking=false;
async function checkRights(){
 if(!currentUser||checking)return;
 checking=true;
 try{
  const fresh=await readAccess();
  if(JSON.stringify(fresh)!==JSON.stringify(access)){
    $('app').classList.add('hidden');document.querySelectorAll('dialog[open]').forEach(d=>d.close());location.reload();
  }
 }catch{ /* RLS still enforced on every database operation. */ }
 finally{checking=false;}
}
window.addEventListener('focus',checkRights);
window.setInterval(checkRights,60000);
supabase.auth.onAuthStateChange((event,session)=>{
 if(currentUser&&(event==='SIGNED_OUT'||(session?.user&&session.user.id!==currentUser.id))){
  $('app').classList.add('hidden');setTimeout(()=>location.reload(),0);
 }
});
function tags(keys){return keys.filter(k=>Object.hasOwn(workspaces,k)).map(k=>'<span class="admin-tag">'+escapeHtml(workspaces[k])+'</span>').join('');}
$('profile-open').onclick=()=>{
 diagCloseMobileMenu();$('profile-name').textContent=access.name||'Мой профиль';
 $('profile-email').textContent=currentUser.email;$('profile-role').textContent=roleNames[access.role];
 $('profile-workspaces').innerHTML=tags(access.workspaces);$('profile-dialog').showModal();
};
$('profile-password').onclick=()=>{$('profile-dialog').close();openPassword('change');};
let adminReady=false;
async function adminCall(body){
 if(!canAdmin())throw Error('Нет прав администратора.');
 const read=body.action==='list';
 const verify=read?'':' Обновите список и проверьте результат перед повтором.';
 for(let attempt=0;attempt<2;attempt++){
  let session;
  try{
   const result=await (attempt?supabase.auth.refreshSession():supabase.auth.getSession());
   session=result.data?.session;
   if(result.error||!session?.access_token||session.user?.id!==currentUser?.id)throw Error();
  }catch{throw Error('Не удалось подтвердить сессию. Выйдите из CVM Hub и войдите снова.');}
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),30000);
  let response,data;
  try{
   response=await fetch(SUPABASE_URL.replace(/\/+$/,'')+'/functions/v1/cvm-admin',{
    method:'POST',redirect:'error',cache:'no-store',credentials:'omit',signal:controller.signal,
    headers:{apikey:SUPABASE_ANON_KEY,Authorization:'Bearer '+session.access_token,'Content-Type':'application/json'},
    body:JSON.stringify(body)
   });
   try{data=await response.json();}catch{data=null;}
  }catch{
   throw Error((controller.signal.aborted?'cvm-admin не ответила за 30 секунд.':'Нет соединения с cvm-admin. Проверьте сеть, публикацию функции и разрешённый адрес сайта (CORS).')+verify);
  }finally{clearTimeout(timer);}
  const status=response.status;
  if(status===401&&read&&!attempt)continue;
  if(response.ok&&data?.ok===true&&(!read||Array.isArray(data.users)))return data;
  let reason;
  if(status===401)reason=/jwt|invalid token|protected header/i.test(data?.message||'')?
   'Supabase отклонил токен. Проверьте настройку Verify JWT в cvm-admin по инструкции.':'Сессия не принята. Войдите заново и проверьте авторизацию cvm-admin.';
  else if(status===404)reason='Функция cvm-admin не найдена. Проверьте проект и имя функции в Supabase → Edge Functions.';
  else if(typeof data?.error==='string'&&data.ok===false)reason=data.error;
  else if(status===403)reason='Доступ запрещён. Проверьте роль и адрес сайта.';
  else if(status===429)reason='Слишком много запросов. Подождите перед повтором.';
  else reason='Проверьте Supabase → Edge Functions → cvm-admin → Logs.'+verify;
  throw Error('cvm-admin · HTTP '+status+' · '+reason);
 }
}
function stateOf(u){return u.blocked?'blocked':u.role==='none'?'none':!u.confirmed_at?'invited':'active';}
function manageable(u){return u.id!==currentUser.id&&u.role!=='owner'&&(u.role!=='admin'||access.role==='owner');}
function drawUsers(){
 const q=$('admin-search').value.toLowerCase().trim(),filter=$('admin-filter').value;
 const labels={blocked:'Заблокирован',active:'Активен',none:'Без доступа',invited:'Ожидает активации'};
 const count=k=>adminUsers.filter(u=>stateOf(u)===k).length;
 $('admin-stats').innerHTML=[['Пользователи',adminUsers.length],['Активные',count('active')],['Без доступа',count('none')],['Заблокированы',count('blocked')]].map(([label,n])=>'<div class="diag-kpi"><strong>'+n+'</strong><span>'+label+'</span></div>').join('');
 $('admin-list').innerHTML=adminUsers.map((u,i)=>{
  const state=stateOf(u),e=escapeHtml;
  if((filter!=='all'&&filter!==state)||!(u.name+' '+u.email).toLowerCase().includes(q))return '';
  const btn=(action,label)=>'<button type="button" class="secondary '+(action==='delete'?'danger-action':'')+'" data-index="'+i+'" data-admin-action="'+action+'">'+label+'</button>';
  const actions=manageable(u)?(u.deletion_pending?'':btn('edit','Права')+(u.role==='none'?'':u.blocked?btn('unblock','Разблокировать'):btn('block','Заблокировать')))+(u.role==='none'&&access.role!=='owner'?'':btn('delete',u.deletion_pending?'Повторить удаление':'Удалить')):'';
  return '<article class="admin-user"><div class="admin-avatar">'+e((u.name||u.email).slice(0,1).toUpperCase())+'</div><div class="admin-person"><strong>'+e(u.name||u.email)+'</strong><span class="diag-caption">'+e(u.email)+'</span><div class="admin-tags"><span class="admin-tag">'+e(roleNames[u.role])+'</span><span class="diag-pill" data-state="'+(state==='active'?'ready':state==='blocked'?'error':'warning')+'">'+(u.deletion_pending?'Удаление не завершено':labels[state])+'</span></div><div class="admin-tags">'+tags(u.workspaces)+'</div></div><div class="admin-actions">'+actions+'</div></article>';
 }).join('')||'<p class="muted">Нет совпадений</p>';
}
function setBusy(on){
 adminBusy=on;
 for(const id of ['admin-add','admin-save','admin-refresh','admin-close','admin-editor-close','admin-confirm-cancel','admin-confirm-go'])$(id).disabled=on;
 $('admin-add').disabled=on||!adminReady; $('admin-list').inert=on;
}
function closeEditor(){
 editing=null;$('admin-editor').hidden=true;$('admin-layout').classList.remove('has-editor');
 $('admin-temp').value='';$('admin-temp').type='password';$('admin-reveal').textContent='Показать';
}
async function refreshUsers(message=''){
 adminReady=false;setBusy(true);$('admin-status').textContent='Загружаем пользователей…';
 try{
  adminUsers=(await adminCall({action:'list'})).users;drawUsers();adminReady=true;$('admin-status').textContent=message||'Права действуют во всех выбранных проектах.';
 }catch(e){adminUsers=[];$('admin-list').replaceChildren();$('admin-stats').replaceChildren();$('admin-status').textContent=message+' '+e.message;}
 finally{setBusy(false);}
}
$('admin-open').onclick=()=>{
 if(!canAdmin()||adminBusy)return;
 diagCloseMobileMenu();closeEditor();$('admin-search').value='';$('admin-filter').value='all';
 $('admin-dialog').showModal();void refreshUsers();
};
$('admin-refresh').onclick=()=>{closeEditor();void refreshUsers();};
$('admin-search').oninput=drawUsers;$('admin-filter').onchange=drawUsers;
$('admin-dialog').addEventListener('close',()=>{closeEditor();adminUsers=[];$('admin-list').replaceChildren();});
for(const id of ['admin-dialog','admin-confirm-dialog'])$(id).addEventListener('cancel',e=>{if(adminBusy)e.preventDefault();});
const projectBoxes=()=>[...document.querySelectorAll('input[name="admin-project"]')];
function roleChanged(){
 const all=$('admin-role').value==='admin';
 for(const b of projectBoxes()){b.disabled=all;if(all)b.checked=true;}
 $('admin-role-hint').textContent=all?'Все четыре проекта и управление сотрудниками.':'Все операции с кампаниями в отмеченных проектах, включая удаление и передачу в Mindbox.';
}
function methodChanged(){
 const temp=!editing&&$('admin-method').value==='password';
 $('admin-temp-row').hidden=!temp;$('admin-temp').disabled=!temp;$('admin-temp').required=temp;
 if(!temp)$('admin-temp').value='';
 $('admin-method-hint').textContent=temp?'Проверьте адрес сотрудника. Почта будет отмечена подтверждённой без отправки письма.':'Сотрудник получит ссылку для установки пароля. Требуется настроенная отправка писем.';
}
function showEditor(u=null){
 closeEditor();editing=u;$('admin-editor').hidden=false;$('admin-layout').classList.add('has-editor');
 $('admin-editor-heading').textContent=u?'Права сотрудника':'Новый пользователь';
 $('admin-email').disabled=!!u;$('admin-email').value=u?.email||'';$('admin-name').value=u?.name||'';
 $('admin-role').querySelector('option[value="admin"]').disabled=access.role!=='owner';
 $('admin-role').value=u?.role==='admin'?'admin':'member';
 for(const b of projectBoxes())b.checked=!!u?.workspaces.includes(b.value);
 $('admin-register-options').hidden=!!u;$('admin-method').value='invite';
 $('admin-form-error').textContent='';$('admin-save').textContent=u?'Сохранить права':'Зарегистрировать';
 roleChanged();methodChanged();$('admin-editor').scrollIntoView({block:'nearest'});$('admin-name').focus();
}
$('admin-add').onclick=()=>showEditor();$('admin-editor-close').onclick=closeEditor;
$('admin-role').onchange=roleChanged;$('admin-method').onchange=methodChanged;
$('admin-reveal').onclick=()=>{const el=$('admin-temp');el.type=el.type==='password'?'text':'password';$('admin-reveal').textContent=el.type==='password'?'Показать':'Скрыть';};
$('admin-generate').onclick=()=>{
 const alphabet='abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%_-';
 $('admin-temp').value='Aa7!'+Array.from(crypto.getRandomValues(new Uint8Array(20)),x=>alphabet[x%alphabet.length]).join('');
 $('admin-temp').type='text';$('admin-reveal').textContent='Скрыть';
};
$('admin-form').onsubmit=async e=>{
 e.preventDefault();if(adminBusy)return;
 const body={action:editing?'edit':'create',name:$('admin-name').value.trim(),role:$('admin-role').value,workspaces:projectBoxes().filter(b=>b.checked).map(b=>b.value)};
 if(!body.name||!body.workspaces.length){$('admin-form-error').textContent='Укажите имя и хотя бы один проект.';return;}
 if(editing)body.target=editing.id;
 else{
  body.email=$('admin-email').value.trim();body.method=$('admin-method').value;
  if(body.method==='password')body.password=$('admin-temp').value;
 }
 if(body.role==='admin'&&editing?.role!=='admin'&&!confirm('Предоставить доступ ко всем проектам и управлению сотрудниками?'))return;
 setBusy(true);$('admin-form-error').textContent='';
 try{
  if(body.action==='create'){
   const existing=(await adminCall({action:'list'})).users;
   if(existing.some(u=>u.email?.trim().toLowerCase()===body.email.toLowerCase()))
    throw Error('Этот email уже есть в Supabase. Закройте форму, обновите список и откройте права сотрудника.');
  }
  const r=await adminCall(body);closeEditor();$('admin-search').value='';$('admin-filter').value='all';await refreshUsers(r.message);}
 catch(err){$('admin-form-error').textContent=err.message;}
 finally{setBusy(false);}
};
$('admin-list').onclick=e=>{
 const b=e.target.closest('[data-admin-action]');if(!b||adminBusy)return;
 const u=adminUsers[Number(b.dataset.index)],action=b.dataset.adminAction;if(!u||!manageable(u))return;
 if(action==='edit')return showEditor(u);
 closeEditor();confirmation={action,target:u.id};
 const label={delete:'Удалить пользователя',block:'Заблокировать доступ',unblock:'Восстановить доступ'}[action];
 $('admin-confirm-title').textContent=label+'?';$('admin-confirm-text').textContent=u.email+' — '+({delete:'учётная запись будет удалена из Supabase Auth без возможности отмены. Кампании сохранятся.',block:'доступ к данным CVM Hub будет закрыт во всех проектах.',unblock:'доступ к назначенным проектам будет восстановлен.'}[action]);
 $('admin-confirm-word').value='';$('admin-confirm-label').hidden=action!=='delete';
 $('admin-confirm-error').textContent='';$('admin-confirm-go').disabled=action==='delete';$('admin-confirm-go').textContent=label;
 $('admin-confirm-dialog').showModal();
};
$('admin-confirm-word').oninput=()=>{$('admin-confirm-go').disabled=adminBusy||$('admin-confirm-word').value.trim()!=='УДАЛИТЬ';};
$('admin-confirm-cancel').onclick=()=>$('admin-confirm-dialog').close();
$('admin-confirm-go').onclick=async()=>{
 if(!confirmation||adminBusy||(confirmation.action==='delete'&&$('admin-confirm-word').value.trim()!=='УДАЛИТЬ'))return;
 setBusy(true);
 try{const r=await adminCall(confirmation);$('admin-confirm-dialog').close();confirmation=null;await refreshUsers(r.message);}
 catch(e){$('admin-confirm-error').textContent=e.message;}
 finally{setBusy(false);}
};
void checkSession();
