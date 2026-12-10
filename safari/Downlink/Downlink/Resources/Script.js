const send = (command) => webkit.messageHandlers.controller.postMessage(command);
function show(enabled, stale) {
    const status = document.querySelector('#extension-status');
    status.textContent = typeof enabled === 'boolean' ? (enabled ? '已启用' : '未启用') : '无法确认';
    if (stale && typeof enabled === 'boolean') status.textContent += '（上次确认）';
    status.dataset.state = enabled === true && !stale ? 'ok' : 'warning';
}
function showLoginItem(state) {
    document.querySelector('.login-item-state').textContent = state.error ? '无法更改登录时启动：' + state.error : state.message;
    const checkbox = document.querySelector('#launch-at-login');
    checkbox.checked = state.action === 'unregister';
    checkbox.indeterminate = state.settings === 'true';
    checkbox.disabled = !['register', 'unregister'].includes(state.action);
    document.querySelector('#login-settings').hidden = state.settings !== 'true' && state.action !== 'settings';
}
function showService(state) {
    const status = document.querySelector('#service-status');
    status.textContent = state.running ? '运行中' : (state.error ? '启动失败' : '已停止');
    status.dataset.state = state.running ? 'ok' : 'warning';
    const description = document.querySelector('#service-description');
    description.hidden = state.running;
    description.textContent = state.running ? '' : '启动服务后可恢复 Safari 下载接管。';
    const error = document.querySelector('#service-error');
    error.hidden = !state.error;
    error.textContent = state.error;
    const button = document.querySelector('#toggle-service');
    button.disabled = false;
    button.textContent = state.running ? '停止服务' : '启动服务';
    button.dataset.running = String(state.running);
    document.querySelector('#close-panel-description').textContent = state.running
        ? '下载接管服务继续在后台运行。'
        : '后台服务保持停止。';
}
document.querySelector('.open-preferences').addEventListener('click', () => send('open-preferences'));
document.querySelector('#launch-at-login').addEventListener('change', ({ currentTarget }) => {
    currentTarget.disabled = true;
    send(currentTarget.checked ? 'login-enable' : 'login-disable');
});
document.querySelector('#toggle-service').addEventListener('click', () => send('toggle-service'));
document.querySelector('#refresh').addEventListener('click', () => send('refresh'));

document.querySelector('#login-settings').addEventListener('click', () => send('login-settings'));

document.querySelector('#close-panel').addEventListener('click', () => send('close-panel'));
document.querySelector('#quit-downlink').addEventListener('click', () => send('quit-downlink'));


const ruleSource = document.querySelector('#rule-source');
const localRulesPanel = document.querySelector('.local-rules');
const ruleSearch = document.querySelector('#rule-search');
const ruleList = document.querySelector('#local-rule-list');
const resetRules = document.querySelector('#reset-rules');
const addRule = document.querySelector('#add-rule');
const localRuleFeedback = document.querySelector('#local-rule-feedback');
let draftRules = [];
let localRequestSequence = 0;
let pendingLocalRequest = '';

const ruleIconPaths = {
    edit: 'M4 13l-1 4 4-1L16 7l-3-3-9 9z M11.5 5.5l3 3',
    delete: 'M3 5h14 M7 5V3h6v2 M5 5l1 12h8l1-12 M8 8v6 M12 8v6',
    confirm: 'M4 10l4 4 8-8',
    cancel: 'M5 5l10 10 M15 5L5 15'
};

function ruleIconButton(icon, label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'rule-icon rule-icon-' + icon;
    button.title = label;
    button.setAttribute('aria-label', label);
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', ruleIconPaths[icon]);
    svg.append(path);
    button.append(svg);
    button.addEventListener('click', action);
    return button;
}

function isValidLocalRule(query) {
    const pattern = query.startsWith('iframe:') ? query.slice('iframe:'.length) : query;
    const exact = pattern.startsWith('=');
    const rule = exact ? pattern.slice(1) : pattern;
    const parts = /^(?:https?:\/\/)?(\*\.)?([a-z0-9.-]+)(?::[0-9]+)?(\/[^\s?#,\\]*)?(?:\?[^\s&=#*,]+=[^\s&#*,]*)?$/i.exec(rule);
    if (!parts || new TextEncoder().encode(query).length > 512) return false;
    const [, subdomains, host, path = '/'] = parts;
    if (subdomains && (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(host) || /^\d+(?:\.\d+){3}$/.test(host))) return false;
    if (host === '127.0.0.1' && ((!exact && path === '/') || path.startsWith('/downlink-dnr/'))) return false;
    return exact || path.split('/').every((part) => !part.includes('*') || part === '*');
}

function cleanPastedLocalRule(text) {
    const input = text.trim();
    const prefix = input.startsWith('iframe:') ? 'iframe:' : '';
    const raw = input.slice(prefix.length);
    if (!/^https?:\/\//i.test(raw)) return null;
    if (/^https?:\/\/\*\./i.test(raw) && isValidLocalRule(input)) return null;
    if (!/^https?:\/\/[^/?#]/i.test(raw) || /[\s\\]/.test(raw)) return '';
    try {
        const url = new URL(raw);
        if (url.username || url.password) return '';
        if (url.pathname === '/') return !url.search && !url.hash && isValidLocalRule(prefix + url.host) ? prefix + url.host : '';
        const exact = url.pathname.endsWith('/') || url.pathname.includes('*');
        const rule = prefix + (exact ? '=' : '') + url.host + url.pathname;
        return isValidLocalRule(rule) ? rule : '';
    } catch {
        return '';
    }
}

function cleanLocalRulePaste(event) {
    const pasted = event.clipboardData?.getData('text/plain');
    if (!pasted) return;
    const rule = cleanPastedLocalRule(pasted);
    if (rule === null) return;
    event.preventDefault();
    if (!rule) {
        showLocalRuleFeedback('请粘贴带有具体路径、且不含用户名或密码的 HTTP(S) 链接。', true);
        return;
    }
    const input = event.currentTarget;
    input.value = rule;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    showLocalRuleFeedback('已提取域名和路径，请确认后保存。');
}

function editLocalRule(row, rule) {
    const input = document.createElement('input');
    input.type = 'text';
    input.value = rule;
    input.spellcheck = false;
    input.setAttribute('aria-label', '编辑规则');
    input.setAttribute('data-rule-edit', '');
    const finish = () => {
        renderLocalRules();
        ruleSearch.focus();
    };
    const confirm = () => {
        const value = input.value.trim();
        if (!isValidLocalRule(value) || (value !== rule && draftRules.includes(value))) {
            input.focus();
            return;
        }
        draftRules = draftRules.map((item) => item === rule ? value : item);
        finish();
        if (value !== rule) persistLocalRules();
    };
    const accept = ruleIconButton('confirm', '确认修改', confirm);
    const validate = () => {
        const value = input.value.trim();
        accept.disabled = !isValidLocalRule(value) || (value !== rule && draftRules.includes(value));
    };
    input.addEventListener('input', validate);
    input.addEventListener('paste', cleanLocalRulePaste);
    input.addEventListener('keydown', (event) => {
        if (event.isComposing) return;
        if (event.key === 'Enter') confirm();
        if (event.key === 'Escape') finish();
    });
    row.replaceChildren(input, accept, ruleIconButton('cancel', '取消编辑', finish));
    validate();
    input.focus();
    input.select();
}

function renderLocalRules() {
    const query = ruleSearch.value.trim();
    const matches = draftRules.filter((rule) => rule.toLowerCase().includes(query.toLowerCase()));
    ruleList.replaceChildren();
    for (const rule of matches) {
        const row = document.createElement('li');
        const name = document.createElement('span');
        name.textContent = rule;
        const edit = ruleIconButton('edit', '编辑 ' + rule, () => {
            renderLocalRules();
            const currentRow = ruleList.children[matches.indexOf(rule)];
            editLocalRule(currentRow, rule);
        });
        const remove = ruleIconButton('delete', '删除 ' + rule, () => {
            draftRules = draftRules.filter((item) => item !== rule);
            renderLocalRules();
            persistLocalRules();
            ruleSearch.focus();
        });
        edit.disabled = remove.disabled = resetRules.disabled;
        row.append(name, edit, remove);
        ruleList.append(row);
    }
    document.querySelector('#local-rule-count').textContent = draftRules.length + ' 条';
    document.querySelector('#local-rule-empty').textContent = matches.length
        ? '' : (query ? '没有匹配的规则' : '暂无本地规则');
}

function showLocalRuleFeedback(message, error = false) {
    localRuleFeedback.textContent = message;
    localRuleFeedback.classList.toggle('error', error);
}

function persistLocalRules(command = 'save-rules') {
    pendingLocalRequest = String(++localRequestSequence);
    showLocalRuleFeedback('正在保存…');
    send({ command, rules: draftRules.join(', '), localRequest: pendingLocalRequest });
}

function showRules(state) {
    if (state.localRequest && state.localRequest === pendingLocalRequest) {
        pendingLocalRequest = '';
        resetRules.disabled = ruleSearch.disabled = addRule.disabled = false;
        showLocalRuleFeedback(state.status, state.localError === 'true');
    }
    if (!pendingLocalRequest && (!state.localRequest || state.localRequest === String(localRequestSequence))) {
        const rules = [...new Set(state.rules.split(/[,\n]/).map((rule) => rule.trim()).filter(Boolean))];
        if (rules.join(', ') !== draftRules.join(', ') || !ruleList.querySelector('[data-rule-edit]')) {
            draftRules = rules;
            renderLocalRules();
        }
    }
    if (!ruleSource.dataset.edited) ruleSource.value = state.source;
    const status = state.localRequest ? '' : state.status;
    document.querySelector('#rule-status').textContent = [
        status,
        state.remoteCount && '远程规则 ' + state.remoteCount + ' 条',
        state.remoteCommit && '提交 ' + state.remoteCommit.slice(0, 7),
    ].filter(Boolean).join(' · ');
}

ruleSearch.addEventListener('paste', cleanLocalRulePaste);
ruleSearch.addEventListener('input', () => {
    showLocalRuleFeedback('');
    renderLocalRules();
});
document.querySelector('#rule-search-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const rule = ruleSearch.value.trim();
    let error = '';
    if (!isValidLocalRule(rule)) {
        error = '请输入域名或域名与路径，例如 example.com/download/（最多 512 字节）。';
    } else if (draftRules.includes(rule)) {
        error = '这条规则已存在。';
    } else if (draftRules.length >= 32) {
        error = '最多可添加 32 条本地规则。';
    }
    showLocalRuleFeedback(error, Boolean(error));
    if (error) {
        ruleSearch.focus();
        return;
    }
    draftRules.push(rule);
    ruleSearch.value = '';
    renderLocalRules();
    persistLocalRules();
    ruleSearch.focus();
});
ruleSource.addEventListener('input', () => { ruleSource.dataset.edited = 'true'; });
resetRules.addEventListener('click', () => {
    ruleSearch.value = '';
    resetRules.disabled = ruleSearch.disabled = addRule.disabled = true;
    renderLocalRules();
    persistLocalRules('reset-rules');
});
document.querySelector('#sync-rules').addEventListener('click', () => {
    send({ command: 'sync-rules', source: ruleSource.value });
});
localRulesPanel.addEventListener('toggle', () => {
    if (localRulesPanel.open) send('read-rules');
});
renderLocalRules();
