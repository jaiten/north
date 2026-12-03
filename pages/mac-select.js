// macOS-style pop-up buttons for every <select> on the page.
// The native <select> stays in the DOM as the source of truth: existing
// controllers keep reading and writing .value and listening for "change", and
// this layer only draws the button and the menu on top of it.
(() => {
  const CHECK = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.2 6.4 4.9 9 9.8 3.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const CHEVRONS = '<svg viewBox="0 0 8 12" aria-hidden="true"><path d="M1.6 4.4 4 2 6.4 4.4M1.6 7.6 4 10l2.4-2.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const EDGE = 6;            // closest a menu may sit to the window edge
  const BLINK_MS = 70;       // the chosen item flashes once, as on the Mac
  let uid = 0;
  let openMenu = null;

  function enhance(select) {
    if (select.dataset.macSelect) return;
    select.dataset.macSelect = '1';
    const id = 'mac-select-' + (++uid);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mac-select';
    button.id = id;
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-expanded', 'false');
    for (const attr of ['aria-label', 'aria-labelledby', 'title']) {
      if (select.hasAttribute(attr)) button.setAttribute(attr, select.getAttribute(attr));
    }
    button.innerHTML = '<span class="mac-select-label"></span><span class="mac-select-arrows">' + CHEVRONS + '</span>';
    const label = button.firstChild;

    select.classList.add('mac-select-native');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');
    select.after(button);

    const sync = () => {
      const opt = select.options[select.selectedIndex];
      label.textContent = opt ? opt.textContent : '';
      button.disabled = select.disabled;
    };

    // Controllers set .value / .selectedIndex directly (and snap values back
    // when a challenge is cancelled), which fires no event. Watch both.
    for (const prop of ['value', 'selectedIndex']) {
      const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
      Object.defineProperty(select, prop, {
        configurable: true,
        get() { return desc.get.call(this); },
        set(v) { desc.set.call(this, v); sync(); }
      });
    }
    new MutationObserver(sync).observe(select, { attributes: true, attributeFilter: ['disabled'], childList: true, subtree: true });
    select.addEventListener('change', sync);
    sync();

    button.addEventListener('pointerdown', event => {
      if (event.button !== 0 || button.disabled) return;
      event.preventDefault();
      button.focus({ preventScroll: true });
      if (openMenu?.button === button) { closeMenu(); return; }
      open(select, button, sync, { viaPointer: true });
    });
    // Keyboard and assistive-tech activation (pointer opening is handled above).
    button.addEventListener('click', event => {
      if (event.detail !== 0) return;
      if (openMenu?.button !== button) open(select, button, sync, {});
    });
    button.addEventListener('keydown', event => {
      if (['ArrowDown', 'ArrowUp', ' ', 'Enter'].includes(event.key)) {
        event.preventDefault();
        if (openMenu?.button !== button) open(select, button, sync, {});
      }
    });
  }

  function open(select, button, sync, { viaPointer }) {
    closeMenu(true);
    const menu = document.createElement('div');
    menu.className = 'mac-menu';
    menu.setAttribute('role', 'listbox');
    menu.tabIndex = -1;
    menu.id = button.id + '-menu';
    button.setAttribute('aria-controls', menu.id);
    if (button.hasAttribute('aria-labelledby')) menu.setAttribute('aria-labelledby', button.getAttribute('aria-labelledby'));
    else if (button.hasAttribute('aria-label')) menu.setAttribute('aria-label', button.getAttribute('aria-label'));

    const items = [...select.options].map((opt, i) => {
      const item = document.createElement('div');
      item.className = 'mac-menu-item';
      item.id = menu.id + '-' + i;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(i === select.selectedIndex));
      if (opt.disabled) item.setAttribute('aria-disabled', 'true');
      item.innerHTML = '<span class="mac-menu-check">' + (i === select.selectedIndex ? CHECK : '') + '</span><span class="mac-menu-text"></span>';
      item.lastChild.textContent = opt.textContent;
      menu.append(item);
      return item;
    });
    document.body.append(menu);

    const state = { menu, button, select, items, active: -1, openedAt: performance.now(), viaPointer, typed: '', typedAt: 0, closing: false };
    openMenu = state;
    button.setAttribute('aria-expanded', 'true');
    button.classList.add('open');

    place(state);
    setActive(state, viaPointer ? -1 : Math.max(0, select.selectedIndex), false);
    menu.focus({ preventScroll: true });

    menu.addEventListener('pointermove', event => {
      const item = event.target.closest('.mac-menu-item');
      setActive(state, item ? items.indexOf(item) : -1, false);
    });
    menu.addEventListener('pointerleave', () => setActive(state, -1, false));
    menu.addEventListener('pointerup', event => {
      const item = event.target.closest('.mac-menu-item');
      if (!item) return;
      // The release that ends the opening press only chooses after a drag
      // (press, slide to an item, let go), the same as a Mac pop-up button.
      if (state.viaPointer && performance.now() - state.openedAt < 250) { state.viaPointer = false; return; }
      choose(state, items.indexOf(item), sync);
    });
    // A press-and-drag that ends back on the button keeps the menu open.
    document.addEventListener('pointerup', state.onUp = () => { state.viaPointer = false; }, { once: true });
    menu.addEventListener('keydown', event => onKey(event, state, sync));
    menu.addEventListener('focusout', event => {
      if (!menu.contains(event.relatedTarget) && event.relatedTarget !== button) closeMenu();
    });
  }

  function place({ menu, button, select, items }) {
    const b = button.getBoundingClientRect();
    const labelBox = button.querySelector('.mac-select-label').getBoundingClientRect();
    const sel = items[Math.max(0, select.selectedIndex)];
    menu.style.minWidth = Math.ceil(b.width) + 'px';
    menu.style.maxHeight = (innerHeight - EDGE * 2) + 'px';
    const textOffset = sel.querySelector('.mac-menu-text').offsetLeft;
    // Lay the chosen item exactly over the button's label, then pull it back
    // inside the window if that would run off an edge.
    let left = labelBox.left - textOffset;
    let top = b.top + b.height / 2 - (sel.offsetTop + sel.offsetHeight / 2);
    const w = menu.offsetWidth, h = menu.offsetHeight;
    left = Math.min(Math.max(EDGE, left), innerWidth - EDGE - w);
    if (top < EDGE) { menu.scrollTop = EDGE - top; top = EDGE; }
    if (top + h > innerHeight - EDGE) top = Math.max(EDGE, innerHeight - EDGE - h);
    menu.style.left = Math.round(left) + 'px';
    menu.style.top = Math.round(top) + 'px';
  }

  function setActive(state, index, scroll) {
    state.items.forEach((item, i) => item.classList.toggle('active', i === index));
    state.active = index;
    if (index >= 0) {
      state.menu.setAttribute('aria-activedescendant', state.items[index].id);
      if (scroll) state.items[index].scrollIntoView({ block: 'nearest' });
    } else {
      state.menu.removeAttribute('aria-activedescendant');
    }
  }

  function step(state, from, dir) {
    const n = state.items.length;
    for (let i = from + dir; i >= 0 && i < n; i += dir) {
      if (!state.select.options[i].disabled) return i;
    }
    return from;
  }

  function onKey(event, state, sync) {
    const { items, select } = state;
    let next = null;
    switch (event.key) {
      case 'ArrowDown': next = event.altKey || event.metaKey ? step(state, items.length, -1) : step(state, state.active, 1); break;
      case 'ArrowUp': next = event.altKey || event.metaKey ? step(state, -1, 1) : step(state, state.active < 0 ? items.length : state.active, -1); break;
      case 'Home': case 'PageUp': next = step(state, -1, 1); break;
      case 'End': case 'PageDown': next = step(state, items.length, -1); break;
      case 'Enter': case ' ':
        event.preventDefault();
        if (state.active >= 0) choose(state, state.active, sync); else closeMenu();
        return;
      case 'Escape':
        event.preventDefault(); event.stopPropagation();
        closeMenu(); return;
      case 'Tab':
        closeMenu(); return;
      default:
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey) {
          const now = performance.now();
          state.typed = (now - state.typedAt > 800 ? '' : state.typed) + event.key.toLowerCase();
          state.typedAt = now;
          const hit = [...select.options].findIndex(o => !o.disabled && o.textContent.trim().toLowerCase().startsWith(state.typed));
          if (hit >= 0) next = hit;
        }
    }
    if (next !== null) { event.preventDefault(); setActive(state, next, true); }
  }

  function choose(state, index, sync) {
    if (state.closing || index < 0 || state.select.options[index].disabled) return;
    state.closing = true;
    const item = state.items[index];
    // One quick blink of the highlight before the menu goes, then commit.
    item.classList.remove('active');
    setTimeout(() => {
      item.classList.add('active');
      setTimeout(() => {
        const { select } = state;
        closeMenu();
        if (select.selectedIndex !== index) {
          select.selectedIndex = index;
          select.dispatchEvent(new Event('input', { bubbles: true }));
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
        sync();
      }, BLINK_MS);
    }, BLINK_MS);
  }

  function closeMenu(instant) {
    const state = openMenu;
    if (!state) return;
    openMenu = null;
    document.removeEventListener('pointerup', state.onUp);
    state.button.setAttribute('aria-expanded', 'false');
    state.button.classList.remove('open');
    if (document.activeElement && state.menu.contains(document.activeElement)) state.button.focus({ preventScroll: true });
    if (instant) { state.menu.remove(); return; }
    state.menu.classList.add('closing');
    setTimeout(() => state.menu.remove(), 160);
  }

  document.addEventListener('pointerdown', event => {
    if (openMenu && !openMenu.menu.contains(event.target) && !openMenu.button.contains(event.target)) closeMenu();
  }, true);
  addEventListener('blur', () => closeMenu());
  addEventListener('resize', () => closeMenu(true));
  document.addEventListener('scroll', event => {
    if (openMenu && !openMenu.menu.contains(event.target)) closeMenu(true);
  }, true);

  document.querySelectorAll('select:not([multiple])').forEach(enhance);
})();
