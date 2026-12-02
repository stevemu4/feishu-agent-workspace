// Runs in the console's private content world on the first-party main document.
(() => {
if (location.origin !== expectedOrigin) return;
if (globalThis.workshopDesktop) { globalThis.workshopDesktop.report(); return; }

const labels = {calculator:'目标测算', briefing:'宣讲 / PPT', copydesk:'文案台'};
const buttons = () => Array.from(document.querySelectorAll('.workshop-nav button'));
const visible = el => !!el && !el.closest('[hidden]');
const textOf = el => el?.textContent?.trim() || '';
const currentTool = () => Object.keys(labels).find(key =>
    buttons().some(b => b.getAttribute('aria-pressed') === 'true' && textOf(b) === labels[key]));
const authenticated = () => visible(document.querySelector('.workshop .account-menu'));
const editorDocument = tool => document.querySelector(tool === 'calculator' ? '.workshop-calculator iframe' : '.workshop-copydesk iframe')?.contentDocument;
let lastReport = '', integrated = true, timer, nextIdentity = 0;
const identity = new WeakMap();
const styledDocuments = new WeakSet();

function updateFrameChrome(tool, enabled) {
    const doc = editorDocument(tool);
    if (!doc?.head || doc.location.origin !== expectedOrigin) return;
    if (!styledDocuments.has(doc)) {
        const style = doc.createElement('style');
        style.textContent = tool === 'calculator'
            ? 'html[data-console-editor] :is(#projHomeBtn,#workshopBriefing){display:none!important}'
            : 'html[data-console-editor] .bar :is(.proj,.brand){display:none!important} html[data-console-editor] .bar-tools{margin-left:auto}';
        doc.head.append(style);
        for (const event of ['change','click']) doc.addEventListener(event,scheduleReport,true);
        styledDocuments.add(doc);
    }
    doc.documentElement.toggleAttribute('data-console-editor', enabled);
}

function projectTitle(tool) {
    if (tool === 'briefing') return document.querySelector('.project-title input')?.value.trim() || '';
    if (tool === 'calculator') {
        const doc = editorDocument(tool);
        return doc?.querySelector('#home')?.hidden ? textOf(doc.querySelector('#stripName')) : '';
    }
    const picker = tool === 'copydesk' && editorDocument(tool)?.querySelector('#projSel');
    return picker && !picker.disabled ? textOf(picker.selectedOptions[0]) : '';
}

function linkedID(tool) {
    if (!projectTitle(tool)) return '';
    const id = tool === 'calculator' ? sessionStorage.getItem('linlee-active-project')
        : tool === 'briefing' ? sessionStorage.getItem('briefing-active-project')
        : editorDocument('copydesk')?.querySelector('#projSel')?.value.replace(/^project:/,'');
    try {
        const data = JSON.parse(localStorage.getItem('linlee-projects-v3'));
        return data?.projects?.some(p => p.id === id) ? id : '';
    } catch { return ''; }
}
function pageState() {
    if (location.pathname === '/login.html') {
        return {phase:new URLSearchParams(location.search).get('mode') === 'password' ? 'support' : 'signedOut'};
    }
    if (!authenticated()) {
        const gate = document.querySelector('.account-gate');
        return {phase:gate?.querySelector('a[href="/login.html"]') ? 'signedOut' : 'loading'};
    }
    const tool = currentTool();
    return {phase:tool ? 'ready' : 'support', tool:tool || '', title:projectTitle(tool), linkedID:linkedID(tool),
        account:textOf(document.querySelector('.account-label')),
        admin:!!document.querySelector('.account-menu a[href="#admin"]')};
}
function report() {
    const state = pageState();
    const enabled = integrated && state.phase === 'ready';
    document.documentElement.toggleAttribute('data-console-editor', enabled);
    for (const tool of ['calculator','copydesk']) updateFrameChrome(tool, enabled);
    const encoded = JSON.stringify(state);
    if (encoded !== lastReport) {
        lastReport = encoded;
        window.webkit.messageHandlers.workshopDesktop.postMessage(state);
    }
}
function scheduleReport() {
    if (!timer) timer = setTimeout(() => { timer = 0; report(); }, 25);
}
const style = document.createElement('style');
style.textContent = [
    'html[data-console-editor] .workshop-top { display:none!important }',
    'html[data-console-editor] :is(.workshop-calculator,.workshop-copydesk) { height:100dvh!important;min-height:0 }',
    'html[data-console-editor] .workshop-briefing .app-shell { display:block!important;min-height:100dvh }',
    'html[data-console-editor] .workshop-briefing :is(.sidebar,.mobile-menu,.page-heading,.guide,main > header .crumb) { display:none!important }',
    'html[data-console-editor] .workshop-briefing .input-grid { grid-template-columns:minmax(0,1fr) }',
    'html[data-console-editor] .workshop-briefing main > header { justify-content:flex-end }',
    'html[data-console-editor] .workshop-briefing main { margin:0!important;width:100% }'
].join('\n');
document.head.append(style);
new MutationObserver(scheduleReport).observe(document.body, {childList:true,subtree:true,attributes:true,attributeFilter:['hidden','aria-pressed']});
addEventListener('hashchange',scheduleReport);
document.addEventListener('input',scheduleReport,true);
document.addEventListener('load',e => { if (e.target.tagName === 'IFRAME') scheduleReport(); },true);

function requireReady() {
    if (!authenticated()) throw Error('请先登录工作坊。');
}
async function waitFor(check) {
    const deadline = Date.now() + 7000;
    do {
        requireReady();
        const value = check();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    throw Error('编辑器没有就绪，请重试。');
}
async function select(tool) {
    requireReady();
    const button = buttons().find(b => textOf(b) === labels[tool]);
    if (!button) throw Error('暂时找不到这个工具，可从菜单打开完整工作坊。');
    if (currentTool() !== tool) button.click();
    await waitFor(() => currentTool() === tool && (tool === 'briefing'
        ? document.querySelector('.project-list .project-select, .workshop-briefing .empty')
        : editorDocument(tool)?.querySelector(tool === 'calculator' ? '#projHomeBtn' : '#projSel')));
}
function briefRows() {
    return Array.from(document.querySelectorAll('.project-list .project-select')).map(button => {
        if (!identity.has(button)) identity.set(button, 'brief-' + (++nextIdentity));
        const label = button.querySelector('span');
        const name = Array.from(label?.childNodes || []).filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('').trim();
        return {id:identity.get(button), name:name || '未命名项目', detail:textOf(button.querySelector('small')), button};
    });
}
function list(tool) {
    if (tool === 'briefing') return briefRows().map(({id,name,detail}) => ({id,name,detail}));
    if (tool === 'copydesk') {
        const picker = editorDocument(tool).querySelector('#projSel');
        return picker.disabled ? [] : Array.from(picker.options).map(o => ({id:o.value,name:textOf(o),detail:''}));
    }
    const doc = editorDocument(tool);
    click(doc.querySelector('#projHomeBtn'));
    if (doc.querySelector('#home').hidden) throw Error('当前测算项目有待处理的修改，请先回到编辑器。');
    return Array.from(doc.querySelectorAll('#homeList [data-open]')).map(button => ({
        id:button.dataset.open,name:textOf(button.querySelector('b')),
        detail:[textOf(button.querySelector('.lv')),textOf(button.querySelector('small'))].filter(Boolean).join(' · ')
    }));
}
function click(button, message) {
    if (!button || button.disabled) throw Error(message || '当前操作暂不可用，请先完成编辑器里的任务。');
    button.click();
}
function calculatorHome(doc) {
    if (doc.querySelector('#home').hidden) click(doc.querySelector('#projHomeBtn'));
    if (doc.querySelector('#home').hidden) throw Error('测算项目有待处理的保存冲突，请回编辑器处理。');
}
function openProject(tool,id) {
    if (tool === 'briefing') {
        const entry = briefRows().find(p => p.id === id);
        click(entry?.button,entry ? '宣讲台正在处理任务，请稍后切换。' : '项目列表已变化，请重新选择。');
        return entry.name;
    }
    const doc = editorDocument(tool);
    if (tool === 'calculator') {
        calculatorHome(doc);
        const entry = Array.from(doc.querySelectorAll('#homeList [data-open]')).find(b => b.dataset.open === id);
        click(entry,'这个项目已移除，请刷新列表。');
        if (!doc.querySelector('#home').hidden || doc.defaultView.sessionStorage.getItem('linlee-active-project') !== id)
            throw Error('测算台未能切换到所选项目，请检查保存状态。');
        return textOf(doc.querySelector('#stripName'));
    }
    const picker = doc.querySelector('#projSel');
    const option = Array.from(picker.options).find(o => o.value === id);
    if (!option) throw Error('文案项目列表已变化，请重新选择。');
    picker.value = id;
    picker.dispatchEvent(new Event('change',{bubbles:true}));
    return textOf(option);
}
async function create(tool,args) {
    const name = String(args.name || '').trim();
    if (!name) throw Error('请填写项目名称。');
    if (tool === 'calculator') {
        const doc = editorDocument(tool);
        calculatorHome(doc);
        const form = doc.querySelector('#createForm');
        const level = Array.from(form.elements.cLevel || []).find(el => el.value === args.level);
        const tag = Array.from(form.elements.cTag || []).find(el => el.value === args.tag);
        if (!level || !tag) throw Error('请选择工作坊支持的项目级别和类型。');
        form.querySelector('#cName').value = name;
        level.checked = true; tag.checked = true;
        form.querySelector('#cLaunch').value = args.launch || '';
        form.requestSubmit();
        if (!doc.querySelector('#home').hidden) throw Error(textOf(doc.querySelector('#cErr')) || '项目未能保存。');
    } else if (tool === 'copydesk') {
        const doc = editorDocument(tool);
        click(doc.querySelector('.bar [data-act="new-project"]'));
        doc.querySelector('#new-project-name').value = name;
        doc.querySelector('#new-project-form').requestSubmit();
        if (doc.querySelector('#new-project-dialog').open) throw Error('请检查文案项目名称。');
    } else {
        const prior = sessionStorage.getItem('briefing-active-project');
        click(document.querySelector('.workshop-briefing .new-project'));
        const field = await waitFor(() => {
            const id = sessionStorage.getItem('briefing-active-project');
            return id && id !== prior && document.querySelector('.project-title input');
        });
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,name);
        field.dispatchEvent(new Event('input',{bubbles:true}));
        await waitFor(() => briefRows().some(row => row.button.closest('.project-row.active') && row.name === name));
    }
    return name;
}
async function dispatch(kind,args) {
    if (kind === 'chrome') { integrated = !args.full; report(); return true; }
    if (kind === 'accountMode') {
        if (location.pathname !== '/login.html') throw Error('请在账号页继续。');
        click(document.getElementById(args.register ? 'tab-register' : 'recover-link')); return true;
    }
    requireReady();
    if (kind === 'logout') { click(document.querySelector('.account-menu > div button')); return true; }
    if (kind === 'theme') { click(document.querySelector('.workshop-theme')); return true; }
    if (kind === 'admin') { click(document.querySelector('.account-menu a[href="#admin"]')); return true; }
    const tool = args.tool;
    if (kind === 'switchLinked') {
        if (currentTool() !== tool || linkedID(tool) !== args.id) throw Error('当前项目已变化，请重新选择。');
        if (document.querySelector('.project-title input')?.disabled && tool === 'briefing') throw Error('请等待当前宣讲任务完成。');
        if (args.to === 'calculator') {
            await select('calculator');
            return openProject('calculator',args.id);
        }
        return dispatch('handoff',{tool:'calculator',id:args.id,to:args.to});
    }
    await select(tool);
    if (kind === 'restore') {
        if (tool === 'briefing') {
            const label = args.calculator ? '导入测算项目' : '恢复宣讲备份';
            click(Array.from(document.querySelectorAll('.workshop-briefing .sidebar-bottom button')).find(b => textOf(b) === label));
        } else if (tool === 'calculator') {
            const doc = editorDocument(tool);
            if (!doc.querySelector('#home').hidden) click(doc.querySelector('#homeRestore'));
            else click(doc.querySelector('.tab[data-tab="records"]'));
            click(doc.querySelector('#restoreRecords'));
        } else { click(editorDocument(tool).querySelector('#import-file')); }
        return true;
    }
    if (kind === 'list') return list(tool);
    if (kind === 'open') return openProject(tool,args.id);
    if (kind === 'create') return await create(tool,args);
    if (kind === 'handoff' && tool === 'calculator') {
        const doc = editorDocument(tool);
        const name = args.id ? openProject(tool,args.id) : projectTitle(tool);
        const id = doc.defaultView.sessionStorage.getItem('linlee-active-project');
        if (!name || !id || (args.id && args.id !== id)) throw Error('请先打开要继续使用的测算项目。');
        if (args.to === 'briefing') {
            click(doc.querySelector('#workshopBriefing'));
            await waitFor(() => currentTool() === 'briefing' && sessionStorage.getItem('briefing-active-project') === id &&
                !document.querySelector('.project-title input')?.disabled && !!projectTitle('briefing'));
            return document.querySelector('.project-title input')?.value || name;
        }
        if (args.to === 'copydesk') {
            if (!args.id) openProject(tool,id);
            await select('copydesk');
            await waitFor(() => Array.from(editorDocument('copydesk')?.querySelector('#projSel')?.options || [])
                .some(option => option.value === 'project:' + id));
            return openProject('copydesk','project:' + id);
        }
    }
    throw Error('此项操作暂不可用。');
}
globalThis.workshopDesktop = {async dispatch(kind,args) {
    try { return await dispatch(kind,args); } finally { report(); }
},report};
report();
})();
