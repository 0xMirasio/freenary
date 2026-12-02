export function mountResistance({chart, series, host, button, status, removeButton, api, pricePoint,
                                  currentCandles, measuring, onMode}) {
  let identifier = '';
  let zones = [];
  let active = false;
  let selected = null;
  let anchor = null;
  let preview = null;
  let gesture = null;
  let revision = 0;
  let mutation = null;

  const primitive = {
    attached({requestUpdate}) { this.invalidate = requestUpdate; },
    paneViews() { return [pane]; }
  };
  const pane = { zOrder: () => 'normal', renderer: () => ({draw: target =>
    target.useMediaCoordinateSpace(({context}) => paint(context))}) };
  series.attachPrimitive(primitive);

  function tell(text) {
    status.textContent = text;
    status.hidden = !text;
  }

  function setActive(value) {
    active = value;
    anchor = null;
    preview = null;
    gesture = null;
    button.setAttribute('aria-pressed', String(active));
    host.classList.toggle('market-drawing', active);
    onMode(active);
    tell(active ? 'Glisse sur le graphique ou clique sur les deux coins de la zone.' : '');
    primitive.invalidate?.();
  }

  function layout(zone) {
    const bars = currentCandles(), scale = chart.timeScale();
    if (!bars.length || zone.end < bars[0].time || zone.start > bars.at(-1).time) return null;
    function x(time) {
      let left = 0, right = bars.length;
      while (left < right) {
        const middle = (left + right) >> 1;
        if (bars[middle].time < time) left = middle + 1;
        else right = middle;
      }
      if (!left) return scale.timeToCoordinate(bars[0].time);
      if (left === bars.length) return scale.timeToCoordinate(bars.at(-1).time);
      const old = bars[left-1].time, next = bars[left].time;
      const x1 = scale.timeToCoordinate(old), x2 = scale.timeToCoordinate(next);
      if (x1 == null || x2 == null) return null;
      return x1 + (x2-x1)*(time-old)/(next-old);
    }
    const a = x(zone.start), b = x(zone.end);
    const top = series.priceToCoordinate(zone.high), bottom = series.priceToCoordinate(zone.low);
    if ([a,b,top,bottom].some(value => value == null)) return null;
    return {x:a, y:top, width:Math.max(4,b-a), height:Math.max(2,bottom-top)};
  }

  function coordinates(a,b) {
    return {start:Math.min(a.time,b.time), end:Math.max(a.time,b.time),
            low:Math.min(a.price,b.price), high:Math.max(a.price,b.price)};
  }

  function paint(ctx) {
    ctx.save();
    const draw = (zone,draft) => {
      const area = layout(zone);
      if (!area) return;
      const chosen = zone.id != null && zone.id === selected;
      ctx.fillStyle = draft ? '#2c986b24' : chosen ? '#238e5d55' : '#2c986b36';
      ctx.strokeStyle = draft ? '#279970' : chosen ? '#146344' : '#25865f';
      ctx.lineWidth = chosen ? 2 : 1;
      ctx.setLineDash(draft ? [4,3] : []);
      ctx.fillRect(area.x,area.y,area.width,area.height);
      ctx.strokeRect(area.x,area.y,area.width,area.height);
    };
    zones.forEach(zone=>draw(zone,false));
    if (active && anchor && preview) draw(coordinates(anchor,preview),true);
    ctx.restore();
  }

  function selectZone(id) {
    selected = id;
    removeButton.hidden = id == null;
    primitive.invalidate?.();
  }

  async function load(next) {
    if (next === identifier) return;
    identifier = next;
    const token = ++revision;
    zones = [];
    selectZone(null);
    setActive(false);
    if (!identifier) return;
    try {
      const result = await api('/api/trading/drawings?' + new URLSearchParams({identifier}));
      if (token !== revision) return;
      zones = result.zones;
      primitive.invalidate?.();
    } catch (error) {
      if (token === revision) tell(error.message);
    }
  }

  async function save(change, success) {
    if (!identifier || mutation) return;
    const token = ++revision;
    mutation = token;
    removeButton.disabled = true;
    try {
      const result = await api('/api/trading/drawings', {identifier,...change});
      if (token !== revision) return;
      zones = result.zones;
      selectZone(null);
      tell(success);
    } catch (error) {
      if (token === revision) tell(error.message);
    } finally {
      if (mutation === token) {
        mutation = null;
        removeButton.disabled = false;
      }
      primitive.invalidate?.();
    }
  }

  function finish(point) {
    const zone = coordinates(anchor,point);
    anchor = preview = null;
    if (zone.high - zone.low < 1e-10 || zone.low <= 0) {
      tell('Choisis deux niveaux de prix différents.');
      primitive.invalidate?.();
      return;
    }
    save(zone,'Zone enregistrée.');
  }

  button.addEventListener('click', () => {
    if (!identifier || !currentCandles().length) {
      tell('Sélectionne un instrument avec des cotations.');
      return;
    }
    setActive(!active);
  });

  host.addEventListener('pointerdown', event => {
    if (measuring() || event.button !== 0 || mutation) return;
    const point = pricePoint(event);
    if (point) gesture = {id:event.pointerId, point, x:event.clientX, y:event.clientY, moved:false};
  });
  host.addEventListener('pointermove', event => {
    if (!active && !gesture) return;
    const point = pricePoint(event);
    if (gesture?.id === event.pointerId && !gesture.moved &&
        Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)>5) {
      gesture.moved = true;
      if (active) anchor = gesture.point;
    }
    if (active && anchor) {
      preview = point;
      primitive.invalidate?.();
    }
  });
  host.addEventListener('pointerup', event => {
    if (gesture?.id !== event.pointerId) return;
    const {moved} = gesture;
    gesture = null;
    const point = pricePoint(event);
    if (!point) return;
    if (!active) {
      if (moved) return;
      const box = host.getBoundingClientRect();
      const x = event.clientX - box.left - chart.priceScale('left').width(), y = event.clientY - box.top;
      const zone = [...zones].reverse().find(item => {
        const area = layout(item);
        return area && x >= area.x && x <= area.x+area.width && y >= area.y && y <= area.y+area.height;
      });
      selectZone(zone?.id ?? null);
    } else if (anchor) finish(point);
    else {
      anchor = point;
      tell('Choisis le second coin de la zone.');
    }
  });
  for (const name of ['pointercancel','pointerleave']) host.addEventListener(name, () => {
    gesture = null;
    preview = null;
    primitive.invalidate?.();
  });
  host.addEventListener('keydown', event => {
    if (event.key === 'Escape' && active) setActive(false);
  });
  const removeSelected = () => {
    if (selected == null || mutation) return;
    save({id:selected,remove:true},'Zone supprimée.');
  };
  removeButton.addEventListener('click', removeSelected);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Delete' || selected == null || event.defaultPrevented) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
    event.preventDefault();
    removeSelected();
  });
  return {load, setActive, get active() { return active; }};
}
