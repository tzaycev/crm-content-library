/* CVM Hub 5.3.0 — pure diagnostics. No network, storage or writes. */
export const PROMOCODE = '${Recipient.CustomField.promocodeCVM}';
export const destinations = ['ios','android','email'];
export const destinationNames = {ios:'Push iOS',android:'Push Android',email:'Email',push:'Push',all:'Кампания',banner:'Баннеры'};
export const targetFields = {ios:'mindbox_url_ios',android:'mindbox_url_android',email:'mindbox_url_email'};
export const defaults = Object.freeze({lengths:true,duplicates:true,promoRequired:true,discounts:true,season:true,
  pushTitle:50,pushBody:160,emailSubject:70,emailPreheader:100});
export function normalizeSettings(value={}) {
  const result={...defaults};
  for(const key of ['lengths','duplicates','promoRequired','discounts','season'])if(typeof value?.[key]==='boolean')result[key]=value[key];
  for(const key of ['pushTitle','pushBody','emailSubject','emailPreheader']){
    const n=Number(value?.[key]);if(Number.isInteger(n)&&n>=10&&n<=1000)result[key]=n;
  }
  return result;
}
const str=x=>String(x??'').trim();
const normalized=x=>str(x).normalize('NFC').replace(/\s+/gu,' ').toLowerCase().replace(/ё/g,'е');
const channelOf=dest=>dest==='email'?'email':'push';
const fields={push:[['title','Заголовок Push'],['body','Текст Push']],email:[['subject','Тема письма'],['preheader','Прехедер'],['email_heading','Заголовок письма']]};
export function themeList(value){
  if(Array.isArray(value))return value.filter(Boolean);
  if(!str(value))return [];
  try{const x=JSON.parse(value);return Array.isArray(x)?x.filter(Boolean):typeof x==='string'&&x?[x]:[];}catch{return [str(value)];}
}
export function fitsTheme(item,allowed){
  if(allowed===null)return true;
  const tags=themeList(item.themes);
  return (tags.length?tags:['__none__']).some(t=>allowed.includes(t));
}
export function targetKey(url,dest){
  try{
    const u=new URL(str(url));
    if(u.protocol!=='https:'||u.hostname!=='detmirru.mindbox.ru'||u.username||u.password||u.port)return null;
    const type=dest==='email'?'email':'mobile-push';
    const match=u.pathname.match(new RegExp('^/newmailings/'+type+'/([0-9]+|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?:/edit)?/?$'));
    return match?u.origin+'/newmailings/'+type+'/'+match[1].toLowerCase():null;
  }catch{return null;}
}
export function bannerURLValid(value){
  try{const u=new URL(str(value));return u.protocol==='https:'&&!!u.hostname&&!u.username&&!u.password;}catch{return false;}
}
const issue=(code,severity,channel,message,action,extra={})=>({code,severity,channel,message,action,...extra});
const contentSig=i=>fields[i.channel]?.map(([k])=>normalized(i[k])).join('\u0000')??'';
const percentageSet=t=>new Set([...str(t).matchAll(/(?:^|[^\d.,])(\d{1,3}(?:[.,]\d+)?)\s*%/gu)].map(m=>Number(m[1].replace(',','.'))).filter(n=>n>0&&n<=100));
function displayLength(text){
  // Length estimates substitute a hypothetical 10-character code; Mindbox/device limits can differ.
  const value=str(text).split(PROMOCODE).join('XXXXXXXXXX');
  return typeof Intl.Segmenter==='function'?[...new Intl.Segmenter('ru',{granularity:'grapheme'}).segment(value)].length:Array.from(value).length;
}
const seasonWords={Зима:/зимн|мороз|снег|сугроб/iu,Лето:/летн|пляж|купальник|купальн|плавк/iu,Осень:/осенн|осенью/iu,Весна:/весенн|весной/iu};
export function inspectItem(c,item,settings=defaults){
  const ch=item.channel, fs=fields[ch];if(!fs)return [];
  const found=[];const add=(code,severity,message,action,field)=>found.push(issue(code,severity,ch,message,action,{recordId:item.id,variant:item.sort_order,field,kind:'item'}));
  const values=fs.map(([key])=>str(item[key]));
  const joined=values.join('\n');
  for(const [key,label] of fs){
    const value=str(item[key]);
    if(!value){add('empty_'+key,key==='preheader'?'warning':'error',label+': поле пустое','Заполните поле.',label);continue;}
    if(/[\uE000-\uF8FF\uFFFD\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u.test(value))
      add('damaged_text','error',label+': возможна повреждённая кодировка','Восстановите символы из оригинального текста и проверьте эмодзи.',label);
    if(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(value))
      add('control_chars','error',label+': скрытые управляющие символы','Удалите лишние управляющие символы.',label);
    const wrongPromo=[...value.matchAll(/\$\{[^{}\r\n]*(?:promo\s*code|promocode)[^{}\r\n]*(?:\}|$)/gimu)].map(m=>m[0]).filter(v=>v!==PROMOCODE);
    if(wrongPromo.length)
      add('wrong_promo','error',label+': неверный параметр промокода','Используйте '+PROMOCODE+'.',label);
    if(/(?:[XХ]{5,})/iu.test(value.replaceAll(PROMOCODE,'')))
      add('promo_placeholder','error',label+': осталась заглушка из X','Замените заглушку на '+PROMOCODE+' или фактический текст.',label);
    if(/(?:[XХ]{1,3})\s*%|\bDD\.MM\b/iu.test(value))
      add('offer_placeholder','warning',label+': незаполненная скидка или дата','Проверьте значение скидки и дату перед отправкой.',label);
    if(settings.lengths){
      const limit={title:settings.pushTitle,body:settings.pushBody,subject:settings.emailSubject,preheader:settings.emailPreheader}[key];
      const count=displayLength(value);
      if(limit&&count>limit)add('long_'+key,'warning',label+': '+count+' символов (ориентир '+limit+')','Сократите текст или проверьте отображение на устройстве.',label);
    }
  }
  const occurrences=joined.split(PROMOCODE).length-1;
  if(settings.promoRequired&&ch==='push'&&/промо[ -]?код/iu.test(joined)&&!occurrences&&!found.some(x=>x.code==='wrong_promo'||x.code==='promo_placeholder'))
    add('missing_promo','warning','Упомянут промокод, но нет стандартного параметра','Убедитесь, что промокод подставляется; возможно, он указан вручную.','Текст Push');
  if(occurrences>1)add('duplicate_promo','warning','Параметр промокода встречается '+occurrences+' раз','Проверьте, не продублирован ли промокод.');
  if(settings.discounts){
    const expected=percentageSet(c.offer),actual=percentageSet(joined);
    if(expected.size===1&&actual.size===1&&![...actual].some(n=>expected.has(n)))
      add('discount_mismatch','warning','Скидка отличается от оффера: '+[...expected][0]+'% → '+[...actual][0]+'%','Сверьте условия акции; это эвристическая проверка.');
  }
  if(settings.season){
    const tags=themeList(item.themes),seasonTags=tags.filter(t=>Object.hasOwn(seasonWords,t));
    if(seasonTags.length===1){
      const actual=Object.keys(seasonWords).filter(t=>seasonWords[t].test(joined));
      if(actual.length===1&&actual[0]!==seasonTags[0])add('season_mismatch','warning','Текст похож на тему «'+actual[0]+'», а выбран тег «'+seasonTags[0]+'»','Проверьте текст и тематику вручную.');
    }
  }
  return found;
}
function bannerFindings(banners,allowed){
  const eligible=banners.filter(b=>b.is_active&&fitsTheme(b,allowed));
  return eligible.filter(b=>!bannerURLValid(b.url)).map(b=>issue('bad_banner','error','email','У активного баннера некорректная HTTPS-ссылка','Исправьте ссылку или отключите этот баннер.',{recordId:b.id,variant:b.sort_order,kind:'banner'}));
}
function seasonalBannerWarning(item,banners,allowed,settings){
  if(!settings.season||!item)return [];
  const tags=themeList(item.themes).filter(t=>Object.hasOwn(seasonWords,t)||t==='Новый год'||t==='1 сентября'||t==='Чёрная пятница');
  if(!tags.length)return [];
  // A winter and New Year banner are compatible; neutral banners are always allowed.
  const valid=new Set(tags); if(valid.has('Новый год'))valid.add('Зима');if(valid.has('Зима'))valid.add('Новый год');
  const mismatches=banners.filter(b=>b.is_active&&fitsTheme(b,allowed)&&themeList(b.themes).some(t=>Object.hasOwn(seasonWords,t)||t==='Новый год'||t==='1 сентября'||t==='Чёрная пятница')&&!themeList(b.themes).some(t=>valid.has(t)));
  return mismatches.length?[issue('banner_theme','warning','email','Есть активные баннеры с другой тематикой ('+mismatches.length+')','Проверьте тематические теги баннеров и письма.',{kind:'banner',recordId:mismatches[0].id,variant:mismatches[0].sort_order})]:[];
}
function activeVariants(c,ch,items,allowed,manual){
  const all=items.filter(i=>i.campaign_id===c.id&&i.channel===ch).sort((a,b)=>(a.sort_order??0)-(b.sort_order??0)|| (manual?String(a.created_at||'').localeCompare(String(b.created_at||'')):String(a.id).localeCompare(String(b.id))));
  const eligible=all.filter(i=>i.enabled&&fitsTheme(i,allowed));
  if(!eligible.length)return null;
  if(manual){
    const n=Number(ch==='push'?c.push_rotation_index:c.email_rotation_index)||0;
    return eligible[((n%eligible.length)+eligible.length)%eligible.length]??null;
  }
  const state=c.rotation_state||{};
  const lastPush=[state.ios,state.android].filter(x=>x?.itemId).sort((a,b)=>String(b.at||'').localeCompare(String(a.at||'')))[0];
  const last=ch==='push'?(state.pendingPush||lastPush?.itemId):state.email?.itemId;
  const idx=all.findIndex(i=>i.id===last);
  return eligible.find(i=>all.indexOf(i)>idx)||eligible[0];
}
export function chooseItem(c,ch,items,allowed,manual=false){return activeVariants(c,ch,items,allowed,manual);}
function effectiveBannerURLs(banners,allowed){return [...new Set(banners.filter(b=>b.is_active&&fitsTheme(b,allowed)).map(b=>b.url).filter(Boolean))];}
function signature(c,dest,item,banners,allowed){
  // Compare exact strings, not normalized copy; preserve rotation's current banner order.
  return JSON.stringify([c[targetFields[dest]]??'',item?.id??null,...(item?fields[item.channel].map(([key])=>item[key]??''):[]),dest==='email'?effectiveBannerURLs(banners,allowed).slice().sort():[]]);
}
export function assessDestination(c,dest,item,banners,allowed,settings=defaults,variants=[]){
  const ch=channelOf(dest),url=str(c[targetFields[dest]]),name=destinationNames[dest];const issues=[];
  const base={campaignId:c.id,campaignCode:c.campaign_code,workspace:c.workspace,dest,url,itemId:item?.id??null,variant:item?.sort_order??null,issues,signature:signature(c,dest,item,banners,allowed)};
  const result=status=>({...base,status});
  if(!url){
    issues.push(issue('not_configured','info',dest,name+': канал не настроен','Если этот канал необходим, добавьте ссылку Mindbox.',{kind:'campaign'}));
    return result('skip');
  }
  if(!targetKey(url,dest))issues.push(issue('bad_target','error',dest,'Некорректная ссылка Mindbox для '+name,'Вставьте ссылку на нужную рассылку Mindbox.',{kind:'campaign'}));
  if(!item||!item.enabled||!fitsTheme(item,allowed))issues.push(issue('no_eligible','error',dest,'Нет доступного варианта '+name,'Проверьте активность вариантов и разрешённые тематики.',{kind:'channel'}));
  else {
    issues.push(...inspectItem(c,item,settings).map(x=>({...x,channel:dest})));
    if(settings.duplicates&&contentSig(item).replace(/\u0000/g,'')){
      const same=variants.filter(i=>i.id!==item.id&&i.campaign_id===c.id&&i.channel===ch&&i.enabled&&fitsTheme(i,allowed)&&contentSig(i)===contentSig(item));
      if(same.length)issues.push(issue('duplicate_content','warning',dest,'Текст совпадает с вариантом № '+same.map(i=>i.sort_order??'—').join(', '),'Убедитесь, что повтор запланирован.',{kind:'item',recordId:item.id,variant:item.sort_order}));
    }
  }
  if(ch==='email'){
    if(!effectiveBannerURLs(banners,allowed).length)issues.push(issue('no_banner','error',dest,'Нет доступного баннера Email','Добавьте или включите баннер разрешённой тематики.',{kind:'banner'}));
    issues.push(...bannerFindings(banners,allowed),...seasonalBannerWarning(item,banners,allowed,settings));
  }
  return result(issues.some(i=>i.severity==='error')?'error':issues.some(i=>i.severity==='warning')?'warning':'ready');
}
export function preflight(cs,items,banners,allowed,settings=defaults,manual=null){
  const byC=groupByCampaign(items),bs=groupByCampaign(banners);
  const rows=[];
  for(const c of cs){
    if(!manual&&!c.rotation_enabled)continue;
    const ci=byC.get(c.id)||[],cb=bs.get(c.id)||[];
    for(const dest of (manual==='push'?['ios','android']:manual==='email'?['email']:destinations)){
      rows.push(assessDestination(c,dest,chooseItem(c,channelOf(dest),ci,allowed,!!manual),cb,allowed,settings,ci));
    }
  }
  // Conflict only among selected, configured destinations. Never choose a winner silently.
  const groups=new Map();
  for(const row of rows){const key=targetKey(row.url,row.dest);if(!key)continue;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(row);}
  for(const group of groups.values())if(group.length>1)for(const row of group){
    row.issues.push(issue('duplicate_target','error',row.dest,'Одна ссылка Mindbox используется в нескольких выбранных каналах: '+group.map(x=>x.campaignCode+' '+destinationNames[x.dest]).join(', '),'Исправьте ссылки или обновите кампании отдельно.',{kind:'campaign'}));row.status='error';
  }
  return rows;
}
export function groupByCampaign(rows){
  const map=new Map();for(const row of rows){if(!map.has(row.campaign_id))map.set(row.campaign_id,[]);map.get(row.campaign_id).push(row);}return map;
}
export function summarize(issues){return issues.some(x=>x.severity==='error')?'error':issues.some(x=>x.severity==='warning')?'warning':'ready';}
export function scanCampaign(c,items,banners,allowed,settings=defaults){
  const issues=[],configured=destinations.filter(d=>str(c[targetFields[d]])),pushConfigured=configured.some(d=>d!=='email'),emailConfigured=configured.includes('email');
  const add=(...args)=>issues.push(issue(...args));
  if(!c.rotation_enabled)add('inactive','info','all','Кампания исключена из пакетной ротации','Не требуется исправление.',{kind:'campaign'});
  if(!configured.length)add('no_targets',c.rotation_enabled?'error':'info','all','Нет ни одной ссылки Mindbox','Настройте хотя бы один нужный канал.',{kind:'campaign'});
  for(const dest of destinations){
    if(str(c[targetFields[dest]])&&!targetKey(c[targetFields[dest]],dest))
      add('bad_target','error',dest,'Некорректная ссылка '+destinationNames[dest],'Вставьте ссылку на нужную рассылку Mindbox.',{kind:'campaign'});
  }
  if(pushConfigured&&configured.filter(d=>d!=='email').length===1){
    const dest=configured.includes('ios')?'android':'ios';
    add('half_push','warning',dest,'Не задана ссылка '+destinationNames[dest],'Проверьте, требуется ли вторая платформа.',{kind:'campaign'});
  }
  for(const ch of ['push','email']){
    const configuredChannel=ch==='push'?pushConfigured:emailConfigured;
    const variants=items.filter(i=>i.channel===ch);
    const eligible=variants.filter(i=>i.enabled&&fitsTheme(i,allowed));
    if(!configuredChannel&&variants.length)add('unlinked_content','info',ch,'Есть '+variants.length+' вариантов, но канал не настроен','Если канал используется, добавьте ссылку Mindbox. Иначе ничего делать не нужно.',{kind:'campaign'});
    if(configuredChannel&&!eligible.length)add('no_eligible',c.rotation_enabled?'error':'info',ch,variants.length?'Нет доступных вариантов при текущих настройках':'Нет вариантов '+destinationNames[ch],'Добавьте вариант или проверьте активность и текущие тематики.',{kind:'channel'});
    for(const item of variants){
      // Defects of unused variants remain visible but are not marked as blocking the current rotation.
      const usable=configuredChannel&&item.enabled&&fitsTheme(item,allowed);
      issues.push(...inspectItem(c,item,settings).map(x=>({...x,severity:usable?x.severity:x.severity==='error'?'warning':'info',inactive:!usable})));
    }
    if(settings.duplicates){
      const groups=new Map();
      for(const i of eligible){const key=contentSig(i);if(!key.replace(/\u0000/g,''))continue;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(i);}
      for(const group of groups.values())if(group.length>1)for(const i of group.slice(1))
        add('duplicate_content',configuredChannel?'warning':'info',ch,'Повтор текста: варианты '+group.map(x=>x.sort_order??'—').join(', '),'Сверьте варианты; одинаковый текст в разных тематиках может быть запланирован.',{kind:'item',recordId:i.id,variant:i.sort_order});
    }
  }
  if(emailConfigured){
    if(!effectiveBannerURLs(banners,allowed).length)add('no_banner',c.rotation_enabled?'error':'info','email','Нет доступных баннеров','Добавьте или включите баннер разрешённой тематики.',{kind:'banner'});
    issues.push(...bannerFindings(banners,allowed));
    issues.push(...seasonalBannerWarning(chooseItem(c,'email',items,allowed),banners,allowed,settings));
  }
  for(const b of banners.filter(b=>!b.is_active||!fitsTheme(b,allowed)||!emailConfigured))if(!bannerURLValid(b.url))
    add('bad_banner','warning','email','Некорректная ссылка неиспользуемого баннера','Проверьте URL перед включением.',{kind:'banner',recordId:b.id,variant:b.sort_order,inactive:true});
  return {campaign:c,issues,status:summarize(issues),counts:{push:items.filter(i=>i.channel==='push').length,email:items.filter(i=>i.channel==='email').length,banners:banners.length}};
}
export function scanAll(cs,items,banners,themeByWorkspace,settings=defaults){
  const ci=groupByCampaign(items),cb=groupByCampaign(banners);
  const results=cs.map(c=>scanCampaign(c,ci.get(c.id)||[],cb.get(c.id)||[],themeByWorkspace[c.workspace]??null,settings));
  const targets=new Map();
  for(const r of results)for(const dest of destinations){
    const key=targetKey(r.campaign[targetFields[dest]],dest);
    if(!key)continue;if(!targets.has(key))targets.set(key,[]);targets.get(key).push({r,dest});
  }
  for(const group of targets.values())if(group.length>1)for(const {r,dest} of group){
    r.issues.push(issue('duplicate_target','warning',dest,'Ссылка также используется: '+group.filter(x=>x.r!==r||x.dest!==dest).map(x=>x.r.campaign.campaign_code+' '+destinationNames[x.dest]).join(', '),'Сверьте ссылки: совместный запуск конфликтующих каналов будет заблокирован.',{kind:'campaign'}));
    r.status=summarize(r.issues);
  }
  return results;
}
export function planAllows(row,skipWarnings=false){return !!row&&(row.status==='ready'||row.status==='warning'&&!skipWarnings);}
export function guard(plan,c,dest,item,banners,allowed,variants=[]){
  const row=plan?.rows.find(x=>x.campaignId===c.id&&x.dest===dest);
  if(!row)return 'Канал не входил в подтверждённую проверку.';
  if(!planAllows(row,plan.skipWarnings))return row.status==='warning'?'Предупреждения: пропущено по настройке. '+row.issues.map(i=>i.message).join('; '):row.issues.map(i=>i.message).join('; ')||'Канал не готов.';
  const current=assessDestination(c,dest,item,banners,allowed,plan.settings,variants);
  if(current.status==='error')return current.issues.filter(i=>i.severity==='error').map(i=>i.message).join('; ');
  if(current.signature!==row.signature)return 'Контент, ссылка или баннеры изменились после проверки. Запустите обновление повторно.';
  if(plan.skipWarnings&&current.status==='warning')return 'Появилось предупреждение: '+current.issues.map(i=>i.message).join('; ');
  // New warning types after approval, e.g. changed campaign offer.
  const warned=new Set(row.issues.map(i=>i.code+':'+i.message));
  if(current.issues.some(i=>i.severity==='warning'&&!warned.has(i.code+':'+i.message)))return 'После подтверждения появились новые предупреждения. Повторите проверку.';
  return '';
}
