import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import python from 'highlight.js/lib/languages/python';
import json from 'highlight.js/lib/languages/json';
import bash from 'highlight.js/lib/languages/bash';
import powershell from 'highlight.js/lib/languages/powershell';
import ini from 'highlight.js/lib/languages/ini';
for(const [name,grammar] of Object.entries({javascript,python,json,bash,powershell,ini}))hljs.registerLanguage(name,grammar);
const escape=text=>String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const language=kind=>({opencode:'json',opencodeV1:'json',curl:'bash',env:'ini',aiPrompt:'plaintext',js:'javascript',py:'python',sh:'bash',ps1:'powershell',pwsh:'powershell'})[kind]||kind||'plaintext';
const highlight=(source,kind)=>{const lang=language(kind);return hljs.getLanguage(lang)?hljs.highlight(String(source),{language:lang,ignoreIllegals:true}).value:escape(source)};
const codeState=new WeakMap();
function setCode(element,source,kind='plaintext'){
 if(!element)return;source=String(source);const lang=language(kind),old=codeState.get(element);if(old?.source===source&&old.lang===lang&&element.querySelector('.syntax-code'))return;
 element.dataset.codeLanguage=kind;element.dataset.noI18n='';element.classList.add('syntax-editor');
 element.innerHTML='<span class="syntax-gutter" aria-hidden="true">'+Array.from({length:source.split('\n').length},(_,i)=>i+1).join('\n')+'</span><code class="syntax-code hljs">'+highlight(source,lang)+'</code>';
 codeState.set(element,{source,lang});
}
const textFor=element=>codeState.get(element)?.source??element.textContent;
function renderMessageCode(element,text){
 element.replaceChildren();let offset=0;const blocks=/```([\w-]*)[^\S\n]*\n([\s\S]*?)```/g;for(const match of String(text).matchAll(blocks)){if(match.index>offset)element.append(document.createTextNode(text.slice(offset,match.index)));const pre=document.createElement('pre');setCode(pre,match[2].replace(/\n$/,''),match[1]||'plaintext');element.append(pre);offset=match.index+match[0].length}if(offset<text.length)element.append(document.createTextNode(text.slice(offset)));
}
window.QuasarWidgets={setCode,highlight,language,textFor,renderMessageCode};
if(typeof document!=='undefined')document.addEventListener('DOMContentLoaded',()=>{
 let active=null,sequence=0,queued=false;
 const enhanced=new Map();const t=text=>window.QuasarI18n?.t(text)||text;
 function close(focus=false){if(!active)return;const previous=active;active=null;previous.popup.remove();previous.button.setAttribute('aria-expanded','false');previous.button.removeAttribute('aria-controls');previous.button.removeAttribute('aria-activedescendant');if(focus&&previous.button.isConnected)previous.button.focus()}
 function enhance(select){
  if(enhanced.has(select)||select.multiple||select.size>1)return;
  const labels=[...select.labels||[]];
  const wrapper=document.createElement('span');wrapper.className='q-select';select.before(wrapper);wrapper.append(select);
  const button=document.createElement('button');button.type='button';button.className='q-select-trigger';button.setAttribute('role','combobox');button.setAttribute('aria-haspopup','listbox');button.setAttribute('aria-expanded','false');button.dataset.noI18n='';if(select.id)button.id=select.id+'-trigger';wrapper.append(button);
  const oldTab=select.getAttribute('tabindex'),oldAria=select.getAttribute('aria-hidden');select.classList.add('q-select-native');select.tabIndex=-1;select.setAttribute('aria-hidden','true');
  const error=document.createElement('span');error.className='q-select-error';error.id='q-select-error-'+(++sequence);error.hidden=true;error.setAttribute('role','alert');error.style.color='var(--ui-danger)';wrapper.after(error);
  const describe=()=>{const ids=[select.getAttribute('aria-describedby'),!error.hidden?error.id:null].filter(Boolean).join(' ');if(ids)button.setAttribute('aria-describedby',ids);else button.removeAttribute('aria-describedby');const message=select.getAttribute('aria-errormessage');if(message)button.setAttribute('aria-errormessage',message);else button.removeAttribute('aria-errormessage')};
  const clearError=()=>{error.hidden=true;error.textContent='';button.removeAttribute('aria-invalid');describe()};
  for(const label of labels)label.addEventListener('click',event=>{if(!select.isConnected||event.target.closest('button,input,select,textarea,a'))return;event.preventDefault();button.focus()});
  const label=()=>select.getAttribute('aria-label')||[...select.labels||[]].map(l=>[...l.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join(' ').trim()).join(' ')||t('Выберите вариант');
  const disabled=option=>option.disabled||(option.parentElement?.tagName==='OPTGROUP'&&option.parentElement.disabled);
  let signature='';const refresh=()=>{const current=select.selectedOptions[0],name=label(),next=JSON.stringify([select.value,select.disabled,select.required,name,select.getAttribute('aria-describedby'),select.getAttribute('aria-errormessage'),document.documentElement.lang,...[...select.options].map(o=>[o.text,disabled(o),o.hidden])]);if(signature===next)return;signature=next;button.disabled=select.disabled;button.setAttribute('aria-label',name);button.setAttribute('aria-required',String(select.required));describe();button.innerHTML='<span class="q-select-value"></span><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 7.5 5 5 5-5"/></svg>';button.querySelector('span').textContent=current?.text||t('Выберите вариант');if(active?.select===select)close()};
  const open=()=>{
   if(select.disabled)return;if(active?.select===select){close();return}close();
   const popup=document.createElement('div');popup.className='q-select-popup';popup.dataset.noI18n='';
   const searchable=select.options.length>5,search=searchable?document.createElement('input'):null;
   if(search){search.type='search';search.className='q-select-search';search.placeholder=t('Поиск вариантов');search.setAttribute('aria-label',t('Поиск вариантов'));popup.append(search)}
   const list=document.createElement('div');list.className='q-select-list';list.id='q-options-'+(++sequence);list.setAttribute('role','listbox');list.setAttribute('aria-label',nameLabel());list.tabIndex=-1;popup.append(list);button.setAttribute('aria-controls',list.id);button.setAttribute('aria-expanded','true');
   if(search){search.setAttribute('role','combobox');search.setAttribute('aria-label',label());search.setAttribute('aria-controls',list.id);search.setAttribute('aria-expanded','true');search.setAttribute('aria-autocomplete','list');const description=button.getAttribute('aria-describedby');if(description)search.setAttribute('aria-describedby',description)}
   (select.closest('dialog')||document.body).append(popup);active={popup,button,select};let matches=[],index=-1;
   function nameLabel(){return label()}
   const position=()=>{if(!button.isConnected){close();return}const r=button.getBoundingClientRect(),width=Math.min(Math.max(r.width,260),innerWidth-24),below=innerHeight-r.bottom-16,above=r.top-16,up=below<200&&above>below,maxHeight=Math.min(380,Math.max(140,up?above:below));popup.style.width=width+'px';popup.style.maxHeight=maxHeight+'px';popup.style.left=Math.max(12,Math.min(r.left,innerWidth-width-12))+'px';if(up){popup.style.bottom=(innerHeight-r.top+6)+'px';popup.style.top='auto'}else{popup.style.top=(r.bottom+6)+'px';popup.style.bottom='auto'}};
   const mark=()=>{[...list.querySelectorAll('[role=option]')].forEach((el,i)=>el.classList.toggle('is-active',i===index));const item=index>=0?list.children[index]:null;if(item&&!disabled(matches[index])){(search||list).setAttribute('aria-activedescendant',item.id);item.scrollIntoView({block:'nearest'})}else(search||list).removeAttribute('aria-activedescendant')};
   const pick=option=>{if(!option||disabled(option))return;select.value=option.value;close(true);select.dispatchEvent(new Event('input',{bubbles:true}));select.dispatchEvent(new Event('change',{bubbles:true}));refresh()};
   const draw=()=>{const q=(search?.value||'').trim().toLowerCase();matches=[...select.options].filter(o=>!o.hidden&&o.text.toLowerCase().includes(q));list.replaceChildren();if(!matches.length){const empty=document.createElement('p');empty.className='q-select-empty';empty.textContent=t('Ничего не найдено');list.append(empty);index=-1;mark();return}for(const [i,option]of matches.entries()){const item=document.createElement('div');item.className='q-select-option';item.id=list.id+'-'+i;item.setAttribute('role','option');item.setAttribute('aria-selected',String(option.selected));item.setAttribute('aria-disabled',String(disabled(option)));const text=document.createElement('span');text.textContent=option.text;item.append(text);if(option.selected)item.insertAdjacentHTML('beforeend','<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m4 10 4 4 8-8"/></svg>');item.addEventListener('pointerdown',e=>e.preventDefault());item.onclick=()=>pick(option);list.append(item)}index=matches.findIndex(o=>o.selected&&!disabled(o));if(index<0)index=matches.findIndex(o=>!disabled(o));mark()};
   popup.addEventListener('keydown',e=>{
    if(e.isComposing)return;
    if(e.key==='Escape'){e.preventDefault();close(true)}
    else if(e.key==='Tab'){close(true)}
    else if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){
     // Home/End edit the search query; list navigation must not steal its caret.
     if(search&&e.target===search&&['Home','End'].includes(e.key))return;
     e.preventDefault();const enabled=matches.map((option,i)=>disabled(option)?-1:i).filter(i=>i>=0);
     if(!enabled.length){index=-1;mark();return}
     if(e.key==='Home')index=enabled[0];else if(e.key==='End')index=enabled.at(-1);
     else{const current=enabled.indexOf(index),step=e.key==='ArrowUp'?-1:1;index=enabled[current<0?(step<0?enabled.length-1:0):(current+step+enabled.length)%enabled.length]}
     mark();
    }else if(e.key==='Enter'){e.preventDefault();pick(matches[index])}
   });
   if(search)search.oninput=draw;active.position=position;position();draw();(search||list).focus();
  };
  button.onclick=open;button.onkeydown=e=>{if(['ArrowDown','ArrowUp','Enter',' '].includes(e.key)){e.preventDefault();open()}else if(e.key==='Escape')close()};
  select.addEventListener('change',()=>{clearError();refresh()});select.addEventListener('invalid',e=>{e.preventDefault();error.textContent=select.validationMessage;error.hidden=!error.textContent;button.setAttribute('aria-invalid','true');describe();button.focus()});select.form?.addEventListener('reset',clearError);
  enhanced.set(select,{refresh,wrapper,button,error,oldTab,oldAria});refresh();
 }
 function process(){queued=false;for(const [select,record]of enhanced){if(!select.isConnected){if(active?.select===select)close();record.error.remove();enhanced.delete(select)}else record.refresh()}
  document.querySelectorAll('select').forEach(enhance);
  document.querySelectorAll('pre').forEach(pre=>{if(pre.querySelector('.syntax-code'))return;const source=pre.textContent,explicit=pre.dataset.codeLanguage;let kind=explicit;if(!kind){const str=source.trim();if((str.startsWith('{')||str.startsWith('['))&&str.length>2){try{JSON.parse(str);kind='json'}catch{}}else if(/^from |^import /.test(str))kind='python';else if(/^curl\s/.test(str))kind='bash';else if(/^const |^let |^await /.test(str))kind='javascript';else if(/^\$body\s*=/.test(str))kind='powershell';else if(/^OPENAI_\w+=/m.test(str))kind='ini'}if(kind)setCode(pre,source,kind)});
 }
 const queue=()=>{if(!queued){queued=true;requestAnimationFrame(process)}};new MutationObserver(queue).observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['disabled','required','hidden','selected','aria-label','aria-describedby','aria-errormessage','data-code-language']});
 document.addEventListener('pointerdown',e=>{if(active&&!active.popup.contains(e.target)&&!active.button.contains(e.target))close()},true);document.addEventListener('scroll',e=>{if(active&&!active.popup.contains(e.target))active.position?.()},true);window.addEventListener('resize',()=>active?.position?.());window.addEventListener('quasar-language',()=>{close();queue()});document.addEventListener('reset',()=>setTimeout(queue,0));process();
});
