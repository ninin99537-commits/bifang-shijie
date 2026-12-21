var zc = Object.defineProperty;
var Mc = (e, t, n) => t in e ? zc(e, t, { enumerable: !0, configurable: !0, writable: !0, value: n }) : e[t] = n;
var it = (e, t, n) => Mc(e, typeof t != "symbol" ? t + "" : t, n);
/**
* @vue/shared v3.5.48
* (c) 2018-present Yuxi (Evan) You and Vue contributors
* @license MIT
**/
// @__NO_SIDE_EFFECTS__
function Gi(e) {
  const t = /* @__PURE__ */ Object.create(null);
  for (const n of e.split(",")) t[n] = 1;
  return (n) => n in t;
}
const ge = {}, on = [], xt = () => {
}, ua = () => !1, Ks = (e) => e.charCodeAt(0) === 111 && e.charCodeAt(1) === 110 && // uppercase letter
(e.charCodeAt(2) > 122 || e.charCodeAt(2) < 97), Vs = (e) => e.startsWith("onUpdate:"), je = Object.assign, Yi = (e, t) => {
  const n = e.indexOf(t);
  n > -1 && e.splice(n, 1);
}, jc = Object.prototype.hasOwnProperty, ae = (e, t) => jc.call(e, t), Y = Array.isArray, Kt = (e) => xn(e) === "[object Map]", un = (e) => xn(e) === "[object Set]", Co = (e) => xn(e) === "[object Date]", q = (e) => typeof e == "function", xe = (e) => typeof e == "string", Ot = (e) => typeof e == "symbol", pe = (e) => e !== null && typeof e == "object", da = (e) => (pe(e) || q(e)) && q(e.then) && q(e.catch), fa = Object.prototype.toString, xn = (e) => fa.call(e), Rc = (e) => xn(e).slice(8, -1), ha = (e) => xn(e) === "[object Object]", Xi = (e) => xe(e) && e !== "NaN" && e[0] !== "-" && "" + parseInt(e, 10) === e, Nn = /* @__PURE__ */ Gi(
  // the leading comma is intentional so empty string "" is also included
  ",key,ref,ref_for,ref_key,onVnodeBeforeMount,onVnodeMounted,onVnodeBeforeUpdate,onVnodeUpdated,onVnodeBeforeUnmount,onVnodeUnmounted"
), Dc = 1e4, Js = (e) => {
  let t = /* @__PURE__ */ Object.create(null), n = 0;
  return (s) => {
    const i = t[s];
    return i !== void 0 ? i : (++n > Dc && (t = /* @__PURE__ */ Object.create(null), n = 1), t[s] = e(s));
  };
}, Nc = /-\w/g, ut = /* @__PURE__ */ Js((e) => e.replace(Nc, (t) => t.slice(1).toUpperCase())), Zc = /\B([A-Z])/g, fn = /* @__PURE__ */ Js(
  (e) => e.replace(Zc, "-$1").toLowerCase()
), pa = /* @__PURE__ */ Js((e) => e.charAt(0).toUpperCase() + e.slice(1)), oi = /* @__PURE__ */ Js((e) => e ? `on${pa(e)}` : ""), kt = (e, t) => !Object.is(e, t), $s = (e, ...t) => {
  for (let n = 0; n < e.length; n++)
    e[n](...t);
}, ma = (e, t, n, s = !1) => {
  Object.defineProperty(e, t, {
    configurable: !0,
    enumerable: !1,
    writable: s,
    value: n
  });
}, is = (e) => {
  const t = parseFloat(e);
  return isNaN(t) ? e : t;
};
let To;
const Ws = () => To || (To = typeof globalThis < "u" ? globalThis : typeof self < "u" ? self : typeof window < "u" ? window : typeof global < "u" ? global : {});
function os(e) {
  if (Y(e)) {
    const t = {};
    for (let n = 0; n < e.length; n++) {
      const s = e[n], i = xe(s) ? Bc(s) : os(s);
      if (i)
        for (const o in i)
          t[o] = i[o];
    }
    return t;
  } else if (xe(e) || pe(e))
    return e;
}
const Fc = /;(?![^(]*\))/g, Lc = /:([^]+)/, Uc = /"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|\\[^]|\/\*[^]*?\*\//g;
function Bc(e) {
  const t = {};
  return e.replace(Uc, (n) => n.startsWith("/*") ? "" : n).split(Fc).forEach((n) => {
    if (n) {
      const s = n.split(Lc);
      s.length > 1 && (t[s[0].trim()] = s[1].trim());
    }
  }), t;
}
function Ve(e) {
  let t = "";
  if (xe(e))
    t = e;
  else if (Y(e))
    for (let n = 0; n < e.length; n++) {
      const s = Ve(e[n]);
      s && (t += s + " ");
    }
  else if (pe(e))
    for (const n in e)
      e[n] && (t += n + " ");
  return t.trim();
}
const Kc = "itemscope,allowfullscreen,disablepictureinpicture,disableremoteplayback,formnovalidate,ismap,nomodule,novalidate,playsinline,readonly", Vc = /* @__PURE__ */ Gi(Kc);
function _a(e) {
  return !!e || e === "";
}
function Jc(e, t, n) {
  if (e.length !== t.length) return !1;
  let s = !0;
  for (let i = 0; s && i < e.length; i++)
    s = Jt(e[i], t[i], n);
  return s;
}
function Io(e, t, n) {
  if (e.size !== t.size) return !1;
  const s = Array.from(t), i = new Uint8Array(s.length);
  for (const o of e) {
    let r = -1;
    for (let a = 0; a < s.length; a++)
      if (!i[a] && Jt(o, s[a], n)) {
        r = a;
        break;
      }
    if (r < 0) return !1;
    i[r] = 1;
  }
  return !0;
}
function Wc(e, t, n) {
  let s = Kt(e), i = Kt(t);
  if (s || i || (s = un(e), i = un(t), s || i))
    return s && i ? Io(e, t, n) : !1;
  const o = Object.keys(e).length, r = Object.keys(t).length;
  if (o !== r)
    return !1;
  for (const a in e) {
    const l = ae(e, a), d = ae(t, a);
    if (l && !d || !l && d || !Jt(e[a], t[a], n))
      return !1;
  }
  return Po(e) === Po(t);
}
function Ao(e, t, n, s) {
  n || (n = [/* @__PURE__ */ new Map(), /* @__PURE__ */ new Map()]);
  const [i, o] = n;
  if (i.has(e) || o.has(t))
    return i.get(e) === t && o.get(t) === e;
  i.set(e, t), o.set(t, e);
  const r = s(e, t, n);
  return i.delete(e), o.delete(t), r;
}
function Jt(e, t, n) {
  if (e === t) return !0;
  let s = Co(e), i = Co(t);
  return s || i ? s && i ? e.getTime() === t.getTime() : !1 : (s = Ot(e), i = Ot(t), s || i ? e === t : (s = Y(e), i = Y(t), s || i ? s && i ? Ao(e, t, n, Jc) : !1 : (s = pe(e), i = pe(t), s || i ? !s || !i ? !1 : Ao(e, t, n, Wc) : String(e) === String(t))));
}
function Hc(e, t) {
  return e.findIndex((n) => Jt(n, t));
}
function Po(e) {
  return Object.getPrototypeOf(e) === null && e[Symbol.toPrimitive] == null && typeof e.toString != "function" && typeof e.valueOf != "function" ? xn(e) : String(e);
}
const ga = (e) => !!(e && e.__v_isRef === !0), D = (e) => xe(e) ? e : e == null ? "" : Y(e) || pe(e) && (e.toString === fa || !q(e.toString)) ? ga(e) ? D(e.value) : JSON.stringify(e, ya, 2) : String(e), ya = (e, t) => ga(t) ? ya(e, t.value) : Kt(t) ? {
  [`Map(${t.size})`]: [...t.entries()].reduce(
    (n, [s, i], o) => (n[ri(s, o) + " =>"] = i, n),
    {}
  )
} : un(t) ? {
  [`Set(${t.size})`]: [...t.values()].map((n) => ri(n))
} : Ot(t) ? ri(t) : pe(t) && !Y(t) && !ha(t) ? String(t) : t, ri = (e, t = "") => {
  var n;
  return (
    // Symbol.description in es2019+ so we need to cast here to pass
    // the lib: es2016 check
    Ot(e) ? `Symbol(${(n = e.description) != null ? n : t})` : e
  );
};
/**
* @vue/reactivity v3.5.48
* (c) 2018-present Yuxi (Evan) You and Vue contributors
* @license MIT
**/
let Ae;
class va {
  // TODO isolatedDeclarations "__v_skip"
  constructor(t = !1) {
    this.detached = t, this._active = !0, this._on = 0, this.effects = [], this.cleanups = [], this._isPaused = !1, this._warnOnRun = !0, this.__v_skip = !0, !t && Ae && (Ae.active ? (this.parent = Ae, this.index = (Ae.scopes || (Ae.scopes = [])).push(
      this
    ) - 1) : (this._active = !1, this._warnOnRun = !1));
  }
  get active() {
    return this._active;
  }
  pause() {
    if (this._active) {
      this._isPaused = !0;
      let t, n;
      if (this.scopes) {
        const s = this.scopes.slice();
        for (t = 0, n = s.length; t < n; t++)
          s[t].pause();
      }
      for (t = 0, n = this.effects.length; t < n; t++)
        this.effects[t].pause();
    }
  }
  /**
   * Resumes the effect scope, including all child scopes and effects.
   */
  resume() {
    if (this._active && this._isPaused) {
      this._isPaused = !1;
      let t, n;
      if (this.scopes) {
        const i = this.scopes.slice();
        for (t = 0, n = i.length; t < n; t++)
          i[t].resume();
      }
      const s = this.effects.slice();
      for (t = 0, n = s.length; t < n; t++)
        s[t].resume();
    }
  }
  run(t) {
    if (this._active) {
      const n = Ae;
      try {
        return Ae = this, t();
      } finally {
        Ae = n;
      }
    }
  }
  /**
   * This should only be called on non-detached scopes
   * @internal
   */
  on() {
    ++this._on === 1 && (this.prevScope = Ae, Ae = this);
  }
  /**
   * This should only be called on non-detached scopes
   * @internal
   */
  off() {
    if (this._on > 0 && --this._on === 0) {
      if (Ae === this)
        Ae = this.prevScope;
      else {
        let t = Ae;
        for (; t; ) {
          if (t.prevScope === this) {
            t.prevScope = this.prevScope;
            break;
          }
          t = t.prevScope;
        }
      }
      this.prevScope = void 0;
    }
  }
  stop(t) {
    if (this._active) {
      this._active = !1;
      let n, s;
      for (n = 0, s = this.effects.length; n < s; n++)
        this.effects[n].stop();
      for (this.effects.length = 0, n = 0, s = this.cleanups.length; n < s; n++)
        this.cleanups[n]();
      if (this.cleanups.length = 0, this.scopes) {
        const i = this.scopes.slice();
        for (n = 0, s = i.length; n < s; n++)
          i[n].stop(!0);
        this.scopes.length = 0;
      }
      if (!this.detached && this.parent && !t) {
        const i = this.parent.scopes.pop();
        i && i !== this && (this.parent.scopes[this.index] = i, i.index = this.index);
      }
      this.parent = void 0;
    }
  }
}
function ba() {
  return Ae;
}
function Gc(e, t = !1) {
  Ae && (Ae.active ? Ae.cleanups.push(e) : e());
}
let ye;
const ai = /* @__PURE__ */ new WeakSet();
class wa {
  constructor(t) {
    this.fn = t, this.deps = void 0, this.depsTail = void 0, this.flags = 5, this.next = void 0, this.cleanup = void 0, this.scheduler = void 0, Ae && (Ae.active ? Ae.effects.push(this) : this.flags &= -2);
  }
  pause() {
    this.flags |= 64;
  }
  resume() {
    this.flags & 64 && (this.flags &= -65, ai.has(this) && (ai.delete(this), this.trigger()));
  }
  /**
   * @internal
   */
  notify() {
    this.flags & 2 && !(this.flags & 32) || this.flags & 8 || ka(this);
  }
  run() {
    if (!(this.flags & 1))
      return this.fn();
    this.flags |= 2, zo(this), Sa(this);
    const t = ye, n = dt;
    ye = this, dt = !0;
    try {
      return this.fn();
    } finally {
      xa(this), ye = t, dt = n, this.flags &= -3;
    }
  }
  stop() {
    if (this.flags & 1) {
      for (let t = this.deps; t; t = t.nextDep)
        eo(t);
      this.deps = this.depsTail = void 0, zo(this), this.onStop && this.onStop(), this.flags &= -2;
    }
  }
  trigger() {
    this.flags & 64 ? ai.add(this) : this.scheduler ? this.scheduler() : this.runIfDirty();
  }
  /**
   * @internal
   */
  runIfDirty() {
    Ei(this) && this.run();
  }
  get dirty() {
    return Ei(this);
  }
}
let $a = 0, Zn, Fn;
function ka(e, t = !1) {
  if (e.flags |= 8, t) {
    e.next = Fn, Fn = e;
    return;
  }
  e.next = Zn, Zn = e;
}
function Qi() {
  $a++;
}
function qi() {
  if (--$a > 0)
    return;
  if (Fn) {
    let t = Fn;
    for (Fn = void 0; t; ) {
      const n = t.next;
      t.next = void 0, t.flags &= -9, t = n;
    }
  }
  let e;
  for (; Zn; ) {
    let t = Zn;
    for (Zn = void 0; t; ) {
      const n = t.next;
      if (t.next = void 0, t.flags &= -9, t.flags & 1)
        try {
          t.trigger();
        } catch (s) {
          e || (e = s);
        }
      t = n;
    }
  }
  if (e) throw e;
}
function Sa(e) {
  for (let t = e.deps; t; t = t.nextDep)
    t.version = -1, t.prevActiveLink = t.dep.activeLink, t.dep.activeLink = t;
}
function xa(e) {
  let t, n = e.depsTail, s = n;
  for (; s; ) {
    const i = s.prevDep;
    s.version === -1 ? (s === n && (n = i), eo(s), Yc(s)) : t = s, s.dep.activeLink = s.prevActiveLink, s.prevActiveLink = void 0, s = i;
  }
  e.deps = t, e.depsTail = n;
}
function Ei(e) {
  for (let t = e.deps; t; t = t.nextDep)
    if (t.dep.version !== t.version || t.dep.computed && (Ea(t.dep.computed) || t.dep.version !== t.version))
      return !0;
  return !!e._dirty;
}
function Ea(e) {
  if (e.flags & 4 && !(e.flags & 16) || (e.flags &= -17, e.globalVersion === Gn) || (e.globalVersion = Gn, !e.isSSR && e.flags & 128 && (!e.deps && !e._dirty || !Ei(e))))
    return;
  e.flags |= 2;
  const t = e.dep, n = ye, s = dt;
  ye = e, dt = !0;
  try {
    Sa(e);
    const i = e.fn(e._value);
    (t.version === 0 || kt(i, e._value)) && (e.flags |= 128, e._value = i, t.version++);
  } catch (i) {
    throw t.version++, i;
  } finally {
    ye = n, dt = s, xa(e), e.flags &= -3;
  }
}
function eo(e, t = !1) {
  const { dep: n, prevSub: s, nextSub: i } = e;
  if (s && (s.nextSub = i, e.prevSub = void 0), i && (i.prevSub = s, e.nextSub = void 0), n.subs === e && (n.subs = s, !s && n.computed)) {
    n.computed.flags &= -5;
    for (let o = n.computed.deps; o; o = o.nextDep)
      eo(o, !0);
  }
  !t && !--n.sc && n.map && n.map.delete(n.key);
}
function Yc(e) {
  const { prevDep: t, nextDep: n } = e;
  t && (t.nextDep = n, e.prevDep = void 0), n && (n.prevDep = t, e.nextDep = void 0);
}
let dt = !0;
const Oa = [];
function Ct() {
  Oa.push(dt), dt = !1;
}
function Tt() {
  const e = Oa.pop();
  dt = e === void 0 ? !0 : e;
}
function zo(e) {
  const { cleanup: t } = e;
  if (e.cleanup = void 0, t) {
    const n = ye;
    ye = void 0;
    try {
      t();
    } finally {
      ye = n;
    }
  }
}
let Gn = 0;
class Xc {
  constructor(t, n) {
    this.sub = t, this.dep = n, this.version = n.version, this.nextDep = this.prevDep = this.nextSub = this.prevSub = this.prevActiveLink = void 0;
  }
}
class to {
  // TODO isolatedDeclarations "__v_skip"
  constructor(t) {
    this.computed = t, this.version = 0, this.activeLink = void 0, this.subs = void 0, this.map = void 0, this.key = void 0, this.sc = 0, this.__v_skip = !0;
  }
  track(t) {
    if (!ye || !dt || ye === this.computed)
      return;
    let n = this.activeLink;
    if (n === void 0 || n.sub !== ye)
      n = this.activeLink = new Xc(ye, this), ye.deps ? (n.prevDep = ye.depsTail, ye.depsTail.nextDep = n, ye.depsTail = n) : ye.deps = ye.depsTail = n, Ca(n);
    else if (n.version === -1 && (n.version = this.version, n.nextDep)) {
      const s = n.nextDep;
      s.prevDep = n.prevDep, n.prevDep && (n.prevDep.nextDep = s), n.prevDep = ye.depsTail, n.nextDep = void 0, ye.depsTail.nextDep = n, ye.depsTail = n, ye.deps === n && (ye.deps = s);
    }
    return n;
  }
  trigger(t) {
    this.version++, Gn++, this.notify(t);
  }
  notify(t) {
    Qi();
    try {
      for (let n = this.subs; n; n = n.prevSub)
        n.sub.notify() && n.sub.dep.notify();
    } finally {
      qi();
    }
  }
}
function Ca(e) {
  if (e.dep.sc++, e.sub.flags & 4) {
    const t = e.dep.computed;
    if (t && !e.dep.subs) {
      t.flags |= 20;
      for (let s = t.deps; s; s = s.nextDep)
        Ca(s);
    }
    const n = e.dep.subs;
    n !== e && (e.prevSub = n, n && (n.nextSub = e)), e.dep.subs = e;
  }
}
const Oi = /* @__PURE__ */ new WeakMap(), an = /* @__PURE__ */ Symbol(
  ""
), Ci = /* @__PURE__ */ Symbol(
  ""
), wn = /* @__PURE__ */ Symbol(
  ""
);
function Ne(e, t, n) {
  if (dt && ye) {
    let s = Oi.get(e);
    s || Oi.set(e, s = /* @__PURE__ */ new Map());
    let i = s.get(n);
    i || (s.set(n, i = new to()), i.map = s, i.key = n), i.track();
  }
}
function jt(e, t, n, s, i, o) {
  const r = Oi.get(e);
  if (!r) {
    Gn++;
    return;
  }
  const a = (l) => {
    l && l.trigger();
  };
  if (Qi(), t === "clear")
    r.forEach(a);
  else {
    const l = Y(e), d = l && Xi(n);
    if (l && n === "length") {
      const u = Number(s);
      r.forEach((c, h) => {
        (h === "length" || h === wn || !Ot(h) && h >= u) && a(c);
      });
    } else
      switch ((n !== void 0 || r.has(void 0)) && a(r.get(n)), d && a(r.get(wn)), t) {
        case "add":
          l ? d && a(r.get("length")) : (a(r.get(an)), Kt(e) && a(r.get(Ci)));
          break;
        case "delete":
          l || (a(r.get(an)), Kt(e) && a(r.get(Ci)));
          break;
        case "set":
          Kt(e) && a(r.get(an));
          break;
      }
  }
  qi();
}
function pn(e) {
  const t = /* @__PURE__ */ le(e);
  return t === e || (Ne(t, "iterate", wn), /* @__PURE__ */ tt(e)) ? t : /* @__PURE__ */ ft(e) ? /* @__PURE__ */ Dt(e) ? t.map((n) => Wt(nt(n))) : t.map(Wt) : t.map(nt);
}
function Hs(e) {
  return Ne(e = /* @__PURE__ */ le(e), "iterate", wn), e;
}
const Qc = (e) => Wt(nt(e));
function Mt(e) {
  return /* @__PURE__ */ ft(e) ? /* @__PURE__ */ Dt(e) ? Qc : Wt : nt;
}
const qc = {
  __proto__: null,
  [Symbol.iterator]() {
    return li(this, Symbol.iterator, Mt(this));
  },
  concat(...e) {
    return pn(this).concat(
      ...e.map((t) => Y(t) ? pn(t) : t)
    );
  },
  entries() {
    const e = Mt(this);
    return li(this, "entries", (t) => (t[1] = e(t[1]), t));
  },
  every(e, t) {
    return Pt(this, "every", e, t, void 0, arguments);
  },
  filter(e, t) {
    return Pt(
      this,
      "filter",
      e,
      t,
      (n) => n.map(Mt(this)),
      arguments
    );
  },
  find(e, t) {
    return Pt(
      this,
      "find",
      e,
      t,
      // only the found item is wrapped, so read the flags only then
      (n) => Mt(this)(n),
      arguments
    );
  },
  findIndex(e, t) {
    return Pt(this, "findIndex", e, t, void 0, arguments);
  },
  findLast(e, t) {
    return Pt(
      this,
      "findLast",
      e,
      t,
      // only the found item is wrapped, so read the flags only then
      (n) => Mt(this)(n),
      arguments
    );
  },
  findLastIndex(e, t) {
    return Pt(this, "findLastIndex", e, t, void 0, arguments);
  },
  // flat, flatMap could benefit from ARRAY_ITERATE but are not straight-forward to implement
  forEach(e, t) {
    return Pt(this, "forEach", e, t, void 0, arguments);
  },
  includes(...e) {
    return ci(this, "includes", e);
  },
  indexOf(...e) {
    return ci(this, "indexOf", e);
  },
  join(e) {
    return pn(this).join(e);
  },
  // keys() iterator only reads `length`, no optimization required
  lastIndexOf(...e) {
    return ci(this, "lastIndexOf", e);
  },
  map(e, t) {
    return Pt(this, "map", e, t, void 0, arguments);
  },
  pop() {
    return In(this, "pop");
  },
  push(...e) {
    return In(this, "push", e);
  },
  reduce(e, ...t) {
    return jo(this, "reduce", e, t);
  },
  reduceRight(e, ...t) {
    return jo(this, "reduceRight", e, t);
  },
  shift() {
    return In(this, "shift");
  },
  // slice could use ARRAY_ITERATE but also seems to beg for range tracking
  some(e, t) {
    return Pt(this, "some", e, t, void 0, arguments);
  },
  splice(...e) {
    return In(this, "splice", e);
  },
  toReversed() {
    return pn(this).toReversed();
  },
  toSorted(e) {
    return pn(this).toSorted(e);
  },
  toSpliced(...e) {
    return pn(this).toSpliced(...e);
  },
  unshift(...e) {
    return In(this, "unshift", e);
  },
  values() {
    return li(this, "values", Mt(this));
  }
};
function li(e, t, n) {
  const s = Hs(e), i = s[t], o = i.call(s);
  if (s !== e && !/* @__PURE__ */ tt(e)) {
    if (o[Symbol.toStringTag] === "Array Iterator") {
      const r = Object.create(Object.getPrototypeOf(o));
      return r.next = () => Mo(o.next(), n), i !== Ta[t] && Object.defineProperties(r, {
        return: {
          get() {
            const a = o.return;
            return typeof a == "function" ? a.bind(o) : a;
          }
        },
        throw: {
          get() {
            const a = o.throw;
            return typeof a == "function" ? a.bind(o) : a;
          }
        }
      }), r;
    }
    o._next = o.next, o.next = () => Mo(o._next(), n);
  }
  return o;
}
function Mo(e, t) {
  return e.done || (e.value = t(e.value)), e;
}
const Ta = Array.prototype;
function Pt(e, t, n, s, i, o) {
  const r = Hs(e), a = r !== e && !/* @__PURE__ */ tt(e), l = r[t];
  if (l !== Ta[t]) {
    const c = l.apply(e, o);
    return a ? nt(c) : c;
  }
  let d = n;
  if (r !== e)
    if (a) {
      const c = Mt(e);
      d = function(h, y) {
        return n.call(this, c(h), y, e);
      };
    } else n.length > 2 && (d = function(c, h) {
      return n.call(this, c, h, e);
    });
  const u = l.call(r, d, s);
  return a && i ? i(u) : u;
}
function jo(e, t, n, s) {
  const i = Hs(e), o = i !== e && !/* @__PURE__ */ tt(e);
  let r = n, a = !1;
  if (i !== e)
    if (o) {
      const d = Mt(e);
      a = s.length === 0, r = function(u, c, h) {
        return a && (a = !1, u = d(u)), n.call(this, u, d(c), h, e);
      };
    } else n.length > 3 && (r = function(d, u, c) {
      return n.call(this, d, u, c, e);
    });
  const l = i[t](r, ...s);
  return a ? Mt(e)(l) : l;
}
function ci(e, t, n) {
  const s = /* @__PURE__ */ le(e);
  Ne(s, "iterate", wn);
  const i = s[t](...n);
  return (i === -1 || i === !1) && /* @__PURE__ */ io(n[0]) ? (n[0] = /* @__PURE__ */ le(n[0]), s[t](...n)) : i;
}
function In(e, t, n = []) {
  Ct(), Qi();
  const s = (/* @__PURE__ */ le(e))[t].apply(e, n);
  return qi(), Tt(), s;
}
const eu = /* @__PURE__ */ Gi("__proto__,__v_isRef,__isVue"), Ia = /* @__PURE__ */ new Set(
  /* @__PURE__ */ Object.getOwnPropertyNames(Symbol).filter((e) => e !== "arguments" && e !== "caller").map((e) => Symbol[e]).filter(Ot)
);
function tu(e) {
  Ot(e) || (e = String(e));
  const t = /* @__PURE__ */ le(this);
  return Ne(t, "has", e), t.hasOwnProperty(e);
}
class Aa {
  constructor(t = !1, n = !1) {
    this._isReadonly = t, this._isShallow = n;
  }
  get(t, n, s) {
    if (n === "__v_skip") return t.__v_skip;
    const i = this._isReadonly, o = this._isShallow;
    if (n === "__v_isReactive")
      return !i;
    if (n === "__v_isReadonly")
      return i;
    if (n === "__v_isShallow")
      return o;
    if (n === "__v_raw")
      return s === (i ? o ? du : ja : o ? Ma : za).get(t) || // receiver is not the reactive proxy, but has the same prototype
      // this means the receiver is a user proxy of the reactive proxy
      Object.getPrototypeOf(t) === Object.getPrototypeOf(s) ? t : void 0;
    const r = Y(t);
    if (!i) {
      let l;
      if (r && (l = qc[n]))
        return l;
      if (n === "hasOwnProperty")
        return tu;
    }
    const a = Reflect.get(
      t,
      n,
      // if this is a proxy wrapping a ref, return methods using the raw ref
      // as receiver so that we don't have to call `toRaw` on the ref in all
      // its class methods
      /* @__PURE__ */ Ze(t) ? t : s
    );
    if ((Ot(n) ? Ia.has(n) : eu(n)) || (i || Ne(t, "get", n), o))
      return a;
    if (/* @__PURE__ */ Ze(a)) {
      const l = r && Xi(n) ? a : a.value;
      return i && pe(l) ? /* @__PURE__ */ Ii(l) : l;
    }
    return pe(a) ? i ? /* @__PURE__ */ Ii(a) : /* @__PURE__ */ Yn(a) : a;
  }
}
class Pa extends Aa {
  constructor(t = !1) {
    super(!1, t);
  }
  set(t, n, s, i) {
    let o = t[n];
    const r = Y(t) && Xi(n);
    if (!this._isShallow) {
      const d = /* @__PURE__ */ ft(o);
      if (!/* @__PURE__ */ tt(s) && !/* @__PURE__ */ ft(s) && (o = /* @__PURE__ */ le(o), s = /* @__PURE__ */ le(s)), !r && /* @__PURE__ */ Ze(o) && !/* @__PURE__ */ Ze(s))
        return d || (o.value = s), !0;
    }
    const a = r ? Number(n) < t.length : ae(t, n), l = Reflect.set(
      t,
      n,
      s,
      /* @__PURE__ */ Ze(t) ? t : i
    );
    return t === /* @__PURE__ */ le(i) && l && (a ? kt(s, o) && jt(t, "set", n, s) : jt(t, "add", n, s)), l;
  }
  deleteProperty(t, n) {
    const s = ae(t, n);
    t[n];
    const i = Reflect.deleteProperty(t, n);
    return i && s && jt(t, "delete", n, void 0), i;
  }
  has(t, n) {
    const s = Reflect.has(t, n);
    return (!Ot(n) || !Ia.has(n)) && Ne(t, "has", n), s;
  }
  ownKeys(t) {
    return Ne(
      t,
      "iterate",
      Y(t) ? "length" : an
    ), Reflect.ownKeys(t);
  }
}
class nu extends Aa {
  constructor(t = !1) {
    super(!0, t);
  }
  set(t, n) {
    return !0;
  }
  deleteProperty(t, n) {
    return !0;
  }
}
const su = /* @__PURE__ */ new Pa(), iu = /* @__PURE__ */ new nu(), ou = /* @__PURE__ */ new Pa(!0);
const Ti = (e) => e, us = (e) => Reflect.getPrototypeOf(e);
function ru(e, t, n) {
  return function(...s) {
    const i = this.__v_raw, o = /* @__PURE__ */ le(i), r = Kt(o), a = e === "entries" || e === Symbol.iterator && r, l = e === "keys" && r, d = i[e](...s), u = n ? Ti : t ? Wt : nt;
    return !t && Ne(
      o,
      "iterate",
      l ? Ci : an
    ), je(
      // inheriting all iterator properties
      Object.create(d),
      {
        // iterator protocol
        next() {
          const { value: c, done: h } = d.next();
          return h ? { value: c, done: h } : {
            value: a ? [u(c[0]), u(c[1])] : u(c),
            done: h
          };
        }
      }
    );
  };
}
function ds(e) {
  return function(...t) {
    return e === "delete" ? !1 : e === "clear" ? void 0 : this;
  };
}
function au(e, t) {
  const n = {
    get(i) {
      const o = this.__v_raw, r = /* @__PURE__ */ le(o), a = /* @__PURE__ */ le(i);
      e || (kt(i, a) && Ne(r, "get", i), Ne(r, "get", a));
      const { has: l } = us(r), d = t ? Ti : e ? Wt : nt;
      if (l.call(r, i))
        return d(o.get(i));
      if (l.call(r, a))
        return d(o.get(a));
      o !== r && o.get(i);
    },
    get size() {
      const i = this.__v_raw;
      return !e && Ne(/* @__PURE__ */ le(i), "iterate", an), i.size;
    },
    has(i) {
      const o = this.__v_raw, r = /* @__PURE__ */ le(o), a = /* @__PURE__ */ le(i);
      return e || (kt(i, a) && Ne(r, "has", i), Ne(r, "has", a)), i === a ? o.has(i) : o.has(i) || o.has(a);
    },
    forEach(i, o) {
      const r = this, a = r.__v_raw, l = /* @__PURE__ */ le(a), d = t ? Ti : e ? Wt : nt;
      return !e && Ne(l, "iterate", an), a.forEach((u, c) => i.call(o, d(u), d(c), r));
    }
  };
  return je(
    n,
    e ? {
      add: ds("add"),
      set: ds("set"),
      delete: ds("delete"),
      clear: ds("clear")
    } : {
      add(i) {
        const o = /* @__PURE__ */ le(this), r = us(o), a = /* @__PURE__ */ le(i), l = !t && !/* @__PURE__ */ tt(i) && !/* @__PURE__ */ ft(i) ? a : i;
        return r.has.call(o, l) || kt(i, l) && r.has.call(o, i) || kt(a, l) && r.has.call(o, a) || (o.add(l), jt(o, "add", l, l)), this;
      },
      set(i, o) {
        !t && !/* @__PURE__ */ tt(o) && !/* @__PURE__ */ ft(o) && (o = /* @__PURE__ */ le(o));
        const r = /* @__PURE__ */ le(this), { has: a, get: l } = us(r);
        let d = a.call(r, i);
        d || (i = /* @__PURE__ */ le(i), d = a.call(r, i));
        const u = l.call(r, i);
        return r.set(i, o), d ? kt(o, u) && jt(r, "set", i, o) : jt(r, "add", i, o), this;
      },
      delete(i) {
        const o = /* @__PURE__ */ le(this), { has: r, get: a } = us(o);
        let l = r.call(o, i);
        l || (i = /* @__PURE__ */ le(i), l = r.call(o, i)), a && a.call(o, i);
        const d = o.delete(i);
        return l && jt(o, "delete", i, void 0), d;
      },
      clear() {
        const i = /* @__PURE__ */ le(this), o = i.size !== 0, r = i.clear();
        return o && jt(
          i,
          "clear",
          void 0,
          void 0
        ), r;
      }
    }
  ), [
    "keys",
    "values",
    "entries",
    Symbol.iterator
  ].forEach((i) => {
    n[i] = ru(i, e, t);
  }), n;
}
function no(e, t) {
  const n = au(e, t);
  return (s, i, o) => i === "__v_isReactive" ? !e : i === "__v_isReadonly" ? e : i === "__v_isShallow" ? t : i === "__v_raw" ? s : Reflect.get(
    ae(n, i) && i in s ? n : s,
    i,
    o
  );
}
const lu = {
  get: /* @__PURE__ */ no(!1, !1)
}, cu = {
  get: /* @__PURE__ */ no(!1, !0)
}, uu = {
  get: /* @__PURE__ */ no(!0, !1)
};
const za = /* @__PURE__ */ new WeakMap(), Ma = /* @__PURE__ */ new WeakMap(), ja = /* @__PURE__ */ new WeakMap(), du = /* @__PURE__ */ new WeakMap();
function fu(e) {
  switch (e) {
    case "Object":
    case "Array":
      return 1;
    case "Map":
    case "Set":
    case "WeakMap":
    case "WeakSet":
      return 2;
    default:
      return 0;
  }
}
// @__NO_SIDE_EFFECTS__
function Yn(e) {
  return /* @__PURE__ */ ft(e) ? e : so(
    e,
    !1,
    su,
    lu,
    za
  );
}
// @__NO_SIDE_EFFECTS__
function hu(e) {
  return so(
    e,
    !1,
    ou,
    cu,
    Ma
  );
}
// @__NO_SIDE_EFFECTS__
function Ii(e) {
  return so(
    e,
    !0,
    iu,
    uu,
    ja
  );
}
function so(e, t, n, s, i) {
  if (!pe(e) || e.__v_raw && !(t && e.__v_isReactive) || e.__v_skip || !Object.isExtensible(e))
    return e;
  const o = i.get(e);
  if (o)
    return o;
  const r = fu(Rc(e));
  if (r === 0)
    return e;
  const a = new Proxy(
    e,
    r === 2 ? s : n
  );
  return i.set(e, a), a;
}
// @__NO_SIDE_EFFECTS__
function Dt(e) {
  return /* @__PURE__ */ ft(e) ? /* @__PURE__ */ Dt(e.__v_raw) : !!(e && e.__v_isReactive);
}
// @__NO_SIDE_EFFECTS__
function ft(e) {
  return !!(e && e.__v_isReadonly);
}
// @__NO_SIDE_EFFECTS__
function tt(e) {
  return !!(e && e.__v_isShallow);
}
// @__NO_SIDE_EFFECTS__
function io(e) {
  return e ? !!e.__v_raw : !1;
}
// @__NO_SIDE_EFFECTS__
function le(e) {
  const t = e && e.__v_raw;
  return t ? /* @__PURE__ */ le(t) : e;
}
function pu(e) {
  return !ae(e, "__v_skip") && Object.isExtensible(e) && ma(e, "__v_skip", !0), e;
}
const nt = (e) => pe(e) ? /* @__PURE__ */ Yn(e) : e, Wt = (e) => pe(e) ? /* @__PURE__ */ Ii(e) : e;
// @__NO_SIDE_EFFECTS__
function Ze(e) {
  return e ? e.__v_isRef === !0 : !1;
}
// @__NO_SIDE_EFFECTS__
function Se(e) {
  return mu(e, !1);
}
function mu(e, t) {
  return /* @__PURE__ */ Ze(e) ? e : new _u(e, t);
}
class _u {
  constructor(t, n) {
    this.dep = new to(), this.__v_isRef = !0, this.__v_isShallow = !1, this._rawValue = n ? t : /* @__PURE__ */ le(t), this._value = n ? t : nt(t), this.__v_isShallow = n;
  }
  get value() {
    return this.dep.track(), this._value;
  }
  set value(t) {
    const n = this._rawValue, s = this.__v_isShallow || /* @__PURE__ */ tt(t) || /* @__PURE__ */ ft(t);
    t = s ? t : /* @__PURE__ */ le(t), kt(t, n) && (this._rawValue = t, this._value = s ? t : nt(t), this.dep.trigger());
  }
}
function Ai(e) {
  return /* @__PURE__ */ Ze(e) ? e.value : e;
}
const gu = {
  get: (e, t, n) => t === "__v_raw" ? e : Ai(Reflect.get(e, t, n)),
  set: (e, t, n, s) => {
    const i = e[t];
    return /* @__PURE__ */ Ze(i) && !/* @__PURE__ */ Ze(n) ? (i.value = n, !0) : Reflect.set(e, t, n, s);
  }
};
function Ra(e) {
  return /* @__PURE__ */ Dt(e) ? e : new Proxy(e, gu);
}
class yu {
  constructor(t, n, s) {
    this.fn = t, this.setter = n, this._value = void 0, this.dep = new to(this), this.__v_isRef = !0, this.deps = void 0, this.depsTail = void 0, this.flags = 16, this.globalVersion = Gn - 1, this.next = void 0, this.effect = this, this.__v_isReadonly = !n, this.isSSR = s;
  }
  /**
   * @internal
   */
  notify() {
    if (this.flags |= 16, !(this.flags & 8) && // avoid infinite self recursion
    ye !== this)
      return ka(this, !0), !0;
  }
  get value() {
    const t = this.dep.track();
    return Ea(this), t && (t.version = this.dep.version), this._value;
  }
  set value(t) {
    this.setter && this.setter(t);
  }
}
// @__NO_SIDE_EFFECTS__
function vu(e, t, n = !1) {
  let s, i;
  return q(e) ? s = e : (s = e.get, i = e.set), new yu(s, i, n);
}
const fs = {}, Cs = /* @__PURE__ */ new WeakMap();
let nn;
function bu(e, t = !1, n = nn) {
  if (n) {
    let s = Cs.get(n);
    s || Cs.set(n, s = []), s.push(e);
  }
}
function wu(e, t, n = ge) {
  const { immediate: s, deep: i, once: o, scheduler: r, augmentJob: a, call: l, onStop: d } = n, u = (k) => i ? k : /* @__PURE__ */ tt(k) || i === !1 || i === 0 ? vt(k, 1) : vt(k);
  let c, h, y, v, _ = !1, m = !1;
  if (/* @__PURE__ */ Ze(e) ? (h = () => e.value, _ = /* @__PURE__ */ tt(e)) : /* @__PURE__ */ Dt(e) ? (h = () => u(e), _ = !0) : Y(e) ? (m = !0, _ = e.some((k) => /* @__PURE__ */ Dt(k) || /* @__PURE__ */ tt(k)), h = () => e.map((k) => {
    if (/* @__PURE__ */ Ze(k))
      return k.value;
    if (/* @__PURE__ */ Dt(k))
      return u(k);
    if (q(k))
      return l ? l(k, 2) : k();
  })) : q(e) ? t ? h = l ? () => l(e, 2) : e : h = () => {
    if (y) {
      Ct();
      try {
        y();
      } finally {
        Tt();
      }
    }
    const k = nn;
    nn = c;
    try {
      return l ? l(e, 3, [v]) : e(v);
    } finally {
      nn = k;
    }
  } : h = xt, t && i) {
    const k = h, z = i === !0 ? 1 / 0 : i;
    h = () => vt(k(), m ? z + 1 : z);
  }
  const p = ba(), f = () => {
    c.stop(), p && p.active && Yi(p.effects, c);
  };
  let x = !1;
  if (o && t) {
    const k = t;
    t = (...z) => {
      x = !0;
      try {
        return k(...z);
      } finally {
        f();
      }
    };
  }
  let F = m ? new Array(e.length).fill(fs) : fs;
  const B = (k) => {
    if (!(x || !(c.flags & 1) || !c.dirty && !k))
      if (t) {
        const z = c.run();
        if (k || i || _ || (m ? z.some((L, W) => kt(L, F[W])) : kt(z, F))) {
          const L = nn;
          Ct();
          try {
            y && y(), nn = c;
            const W = [
              z,
              // pass undefined as the old value when it's changed for the first time
              F === fs ? void 0 : m && F[0] === fs ? [] : F,
              v
            ];
            F = z, l ? l(t, 3, W) : (
              // @ts-expect-error
              t(...W)
            );
          } finally {
            nn = L, Tt();
          }
        }
      } else
        c.run();
  };
  return a && a(B), c = new wa(h), c.scheduler = r ? () => r(B, !1) : B, v = (k) => bu(k, !1, c), y = c.onStop = () => {
    const k = Cs.get(c);
    if (k) {
      if (l)
        l(k, 4);
      else
        for (const z of k) z();
      Cs.delete(c);
    }
  }, d && (c.onStop = () => {
    y(), d();
  }), t ? s ? B(!0) : F = c.run() : r ? r(B.bind(null, !0), !0) : c.run(), f.pause = c.pause.bind(c), f.resume = c.resume.bind(c), f.stop = f, f;
}
function vt(e, t = 1 / 0, n) {
  if (t <= 0 || !pe(e) || e.__v_skip || (n = n || /* @__PURE__ */ new Map(), (n.get(e) || 0) >= t))
    return e;
  if (n.set(e, t), t--, /* @__PURE__ */ Ze(e))
    vt(e.value, t, n);
  else if (Y(e))
    if (/* @__PURE__ */ Dt(e) && !/* @__PURE__ */ ft(e) && !/* @__PURE__ */ tt(e)) {
      const s = /* @__PURE__ */ le(e);
      Ne(s, "iterate", wn);
      for (let i = 0; i < s.length; i++) {
        const o = s[i];
        vt(/* @__PURE__ */ Ze(o) ? o : nt(o), t, n);
      }
    } else
      for (let s = 0; s < e.length; s++)
        vt(e[s], t, n);
  else if (un(e) || Kt(e))
    e.forEach((s) => {
      vt(s, t, n);
    });
  else if (ha(e)) {
    for (const i in e)
      vt(e[i], t, n);
    const s = /* @__PURE__ */ le(e);
    for (const i of Object.getOwnPropertySymbols(s))
      Object.prototype.propertyIsEnumerable.call(s, i) && vt(e[i], t, n);
  }
  return e;
}
/**
* @vue/runtime-core v3.5.48
* (c) 2018-present Yuxi (Evan) You and Vue contributors
* @license MIT
**/
function rs(e, t, n, s) {
  try {
    return s ? e(...s) : e();
  } catch (i) {
    Gs(i, t, n);
  }
}
function ht(e, t, n, s) {
  if (q(e)) {
    const i = rs(e, t, n, s);
    return i && da(i) && i.catch((o) => {
      Gs(o, t, n, void 0, !0);
    }), i;
  }
  if (Y(e)) {
    const i = [];
    for (let o = 0; o < e.length; o++)
      i.push(ht(e[o], t, n, s));
    return i;
  }
}
function Gs(e, t, n, s = !0, i = !1) {
  const o = t ? t.vnode : null, { errorHandler: r, throwUnhandledErrorInProduction: a } = t && t.appContext.config || ge;
  if (t) {
    let l = t.parent;
    const d = t.proxy, u = `https://vuejs.org/error-reference/#runtime-${n}`;
    for (; l; ) {
      const c = l.ec;
      if (c && !l.isUnmounted && // Async failures may outlive stopped scopes whose unmount effects
      // are deferred or discarded by Suspense.
      (!i || l.scope.active)) {
        for (let h = 0; h < c.length; h++)
          if (c[h](e, d, u) === !1)
            return;
      }
      l = l.parent;
    }
    if (r) {
      Ct(), rs(r, null, 10, [
        e,
        d,
        u
      ]), Tt();
      return;
    }
  }
  $u(e, n, o, s, a);
}
function $u(e, t, n, s = !0, i = !1) {
  if (i)
    throw e;
  console.error(e);
}
const Je = [];
let ct = -1;
const bt = [];
let Ut = null, _n = 0;
const Da = /* @__PURE__ */ Promise.resolve();
let Ts = null;
function Na(e) {
  const t = Ts || Da;
  return e ? t.then(this ? e.bind(this) : e) : t;
}
function ku(e) {
  let t = ct + 1, n = Je.length;
  for (; t < n; ) {
    const s = t + n >>> 1, i = Je[s], o = Xn(i);
    o < e || o === e && i.flags & 2 ? t = s + 1 : n = s;
  }
  return t;
}
function oo(e) {
  if (!(e.flags & 1)) {
    const t = Xn(e), n = Je[Je.length - 1];
    !n || // fast path when the job id is larger than the tail
    !(e.flags & 2) && t >= Xn(n) ? Je.push(e) : Je.splice(ku(t), 0, e), e.flags |= 1, Za();
  }
}
function Za() {
  Ts || (Ts = Da.then(Ua));
}
function Su(e) {
  if (!Y(e))
    Ut && e.id === -1 ? Ut.splice(_n + 1, 0, e) : e.flags & 1 || (bt.push(e), e.flags |= 1);
  else
    for (let t = 0; t < e.length; t++)
      bt.push(e[t]);
  Za();
}
function Fa(e, t, n, s = ct + 1) {
  for (; s < Je.length; s++) {
    const i = Je[s];
    if (i && i.flags & 2) {
      if (e && i.id !== e.uid || t !== void 0 && !(i.id >= t))
        continue;
      Je.splice(s, 1), s = e ? s - 1 : ct, i.flags & 4 && (i.flags &= -2), i(), i.flags & 4 || (i.flags &= -2);
    }
  }
}
function La(e, t, n = 0) {
  if (bt.length) {
    let s = bt, i = 0;
    if (t) {
      s = [];
      for (let r = 0; r < bt.length; r++) {
        const a = bt[r];
        (a.i !== void 0 ? !a.i || a.i.uid < n : t.has(a)) ? bt[i++] = a : s.push(a);
      }
    }
    const o = [...new Set(s)].sort((r, a) => Xn(r) - Xn(a));
    if (bt.length = i, Ut) {
      for (let r = 0; r < o.length; r++)
        Ut.push(o[r]);
      return;
    }
    for (Ut = o, _n = 0; _n < Ut.length; _n++) {
      const r = Ut[_n];
      r.flags & 4 && (r.flags &= -2), r.flags & 8 || r(), r.flags &= -2;
    }
    Ut = null, _n = 0;
  }
}
let ui = !1;
function xu(e, t) {
  if (ui) {
    e();
    return;
  }
  const n = t === void 0 ? void 0 : new Set(bt);
  e(), ui = !0;
  try {
    Fa(void 0, t), La(void 0, n, t);
  } finally {
    ui = !1;
  }
}
const Xn = (e) => e.id == null ? e.flags & 2 ? -1 : 1 / 0 : e.id;
function Ua(e) {
  try {
    for (ct = 0; ct < Je.length; ct++) {
      const t = Je[ct];
      t && !(t.flags & 8) && (t.flags & 4 && (t.flags &= -2), rs(
        t,
        t.i,
        t.i ? 15 : 14
      ), t.flags & 4 || (t.flags &= -2));
    }
  } finally {
    for (; ct < Je.length; ct++) {
      const t = Je[ct];
      t && (t.flags &= -2);
    }
    ct = -1, Je.length = 0, La(), Ts = null, (Je.length || bt.length) && Ua();
  }
}
let rt = null, Ba = null;
function Is(e) {
  const t = rt;
  return rt = e, Ba = e && e.type.__scopeId || null, t;
}
function Eu(e, t = rt, n) {
  if (!t || e._n)
    return e;
  const s = (...i) => {
    s._d && Jo(-1);
    const o = Is(t), r = ln.length;
    let a;
    try {
      a = e(...i);
    } finally {
      for (let l = ln.length; l > r; l--) hl();
      Is(o), s._d && Jo(1);
    }
    return a;
  };
  return s._n = !0, s._c = !0, s._d = !0, s;
}
function Qe(e, t) {
  if (rt === null)
    return e;
  const n = qs(rt), s = e.dirs || (e.dirs = []);
  for (let i = 0; i < t.length; i++) {
    const o = t[i];
    let r = o[0];
    const a = o[1], l = o[2], d = o[3] === void 0 ? ge : o[3];
    r && (q(r) && (r = {
      mounted: r,
      updated: r
    }), r.deep && vt(a), s.push({
      dir: r,
      instance: n,
      value: a,
      oldValue: void 0,
      arg: l,
      modifiers: d
    }));
  }
  return e;
}
function qt(e, t, n, s) {
  let i = e;
  if (s === "beforeMount")
    e._mount = e;
  else if (s === "beforeUpdate") {
    const a = t && t._mount;
    a && (a._latest = e, e._mount = a);
  } else if (s === "mounted") {
    const a = e._latest;
    e._mount = e._latest = void 0, a && (i = a, a._mount = void 0);
  }
  const o = i.dirs, r = t && t.dirs;
  for (let a = 0; a < o.length; a++) {
    let l = o[a];
    r ? l.oldValue = r[a].value : s === "mounted" && l.oldValue !== void 0 && (l = je({}, l, { oldValue: void 0 }));
    let d = l.dir[s];
    d && (Ct(), ht(d, n, 8, [
      e.el,
      l,
      i,
      t
    ]), Tt());
  }
}
function Ou(e, t) {
  if (We) {
    let n = We.provides;
    const s = We.parent && We.parent.provides;
    s === n && (n = We.provides = Object.create(s)), n[e] = t;
  }
}
function ks(e, t, n = !1) {
  const s = Ed();
  if (s || yn) {
    let i = yn ? yn._context.provides : s ? s.parent == null || s.ce ? s.vnode.appContext && s.vnode.appContext.provides : s.parent.provides : void 0;
    if (i && e in i)
      return i[e];
    if (arguments.length > 1)
      return n && q(t) ? t.call(s && s.proxy) : t;
  }
}
const Cu = /* @__PURE__ */ Symbol.for("v-scx"), Tu = () => ks(Cu);
function Ss(e, t, n) {
  return Ka(e, t, n);
}
function Ka(e, t, n = ge) {
  const { immediate: s, deep: i, flush: o, once: r } = n, a = je({}, n), l = t && s || !t && o !== "post";
  let d;
  if (ts) {
    if (o === "sync") {
      const v = Tu();
      d = v.__watcherHandles || (v.__watcherHandles = []);
    } else if (!l) {
      const v = () => {
      };
      return v.stop = xt, v.resume = xt, v.pause = xt, v;
    }
  }
  let u = We, c;
  if (u && ba() !== u.scope)
    if (u.scope.active) {
      const v = u.scope.run(() => new va());
      v.run(
        () => Gc(
          () => (
            // deferred: the watchers this unmount stops still report to the owner
            Promise.resolve().then(() => {
              u = null, c && (c.i = null);
            })
          )
        )
      ), a.onStop = () => v.stop();
    } else
      u = null;
  a.call = (v, _, m) => ht(v, u, _, m);
  let h = !1;
  o === "post" ? a.scheduler = (v) => {
    v.i = u, Ke(v, u && u.suspense);
  } : o !== "sync" && (h = !0, a.scheduler = (v, _) => {
    _ ? v() : oo(v);
  }), a.augmentJob = (v) => {
    c = v, t && (v.flags |= 4), h && (v.flags |= 2, u && (v.id = u.uid, v.i = u));
  };
  const y = wu(e, t, a);
  return ts && (d ? d.push(y) : l && y()), y;
}
function Iu(e, t, n) {
  const s = this.proxy, i = xe(e) ? e.includes(".") ? Va(s, e) : () => s[e] : e.bind(s, s);
  let o;
  q(t) ? o = t : (o = t.handler, n = t);
  const r = as(this), a = Ka(i, o.bind(s), n);
  return r(), a;
}
function Va(e, t) {
  const n = t.split(".");
  return () => {
    let s = e;
    for (let i = 0; i < n.length && s; i++)
      s = s[n[i]];
    return s;
  };
}
const Au = /* @__PURE__ */ Symbol("_vte"), Ys = (e) => e.__isTeleport, di = /* @__PURE__ */ Symbol("_leaveCb");
function Pu(e) {
  let t = e[0];
  if (e.length > 1) {
    for (const n of e)
      if (n.type !== pt) {
        t = n;
        break;
      }
  }
  return t;
}
function Ja(e) {
  if (!ro(e))
    return Ys(e.type) && e.children ? Pu(e.children) : e;
  if (e.component)
    return e.component.subTree;
  const { shapeFlag: t, children: n } = e;
  if (n) {
    if (t & 16)
      return n[0];
    if (t & 32 && q(n.default))
      return n.default();
  }
}
function Ln(e, t) {
  if (e.shapeFlag & 6 && e.component) {
    e.transition = t;
    const n = e.component.subTree;
    Ln(
      Ys(n.type) && Ja(n) || n,
      t
    );
  } else if (e.shapeFlag & 128) {
    const n = e.suspense;
    if (n) {
      const s = n.isHydrating ? n.pendingBranch : n.activeBranch;
      s && Ln(s, t.clone(s));
    } else
      e.ssContent.transition = t.clone(e.ssContent), e.ssFallback.transition = t.clone(e.ssFallback);
  } else if (e.transition = t, e.type === ce && Y(e.children)) {
    const n = el(e.children, !1);
    n && Ln(n, t);
  }
}
function Pi(e) {
  if (e.component)
    return Pi(e.component.subTree);
  if (e.type === ce) {
    const t = Y(e.children) && el(e.children, !1);
    return t ? Pi(t) : void 0;
  }
  if (e.type !== pt)
    return e;
}
// @__NO_SIDE_EFFECTS__
function En(e, t) {
  return q(e) ? (
    // #8236: extend call and options.name access are considered side-effects
    // by Rollup, so we have to wrap it in a pure-annotated IIFE.
    je({ name: e.name }, t, { setup: e })
  ) : e;
}
function Wa(e) {
  e.ids = [e.ids[0] + e.ids[2]++ + "-", 0, 0];
}
function Ro(e, t) {
  let n;
  return !!((n = Object.getOwnPropertyDescriptor(e, t)) && !n.configurable);
}
const As = /* @__PURE__ */ new WeakMap();
function Un(e, t, n, s, i = !1) {
  if (Y(e)) {
    e.forEach(
      (_, m) => Un(
        _,
        t && (Y(t) ? t[m] : t),
        n,
        s,
        i
      )
    );
    return;
  }
  if (Bn(s) && !i) {
    s.shapeFlag & 512 && s.type.__asyncResolved && s.component.subTree.component && Un(e, t, n, s.component.subTree);
    return;
  }
  const o = s.shapeFlag & 4 ? qs(s.component) : s.el, r = i ? null : o, { i: a, r: l } = e, d = t && t.r, u = a.refs === ge ? a.refs = {} : a.refs, c = a.setupState, h = /* @__PURE__ */ le(c), y = c === ge ? ua : (_) => Ro(u, _) ? !1 : ae(h, _), v = (_, m) => !(m && Ro(u, m));
  if (d != null && d !== l) {
    if (Do(t), xe(d))
      u[d] = null, y(d) && (c[d] = null);
    else if (/* @__PURE__ */ Ze(d)) {
      const _ = t;
      v(d, _.k) && (d.value = null), _.k && (u[_.k] = null);
    }
  }
  if (q(l))
    rs(l, a, 12, [r, u]);
  else {
    const _ = xe(l), m = /* @__PURE__ */ Ze(l);
    if (_ || m) {
      const p = () => {
        if (e.f) {
          const f = _ ? y(l) ? c[l] : u[l] : v() || !e.k ? l.value : u[e.k];
          if (i)
            Y(f) && Yi(f, o);
          else if (Y(f))
            f.includes(o) || f.push(o);
          else if (_)
            u[l] = [o], y(l) && (c[l] = u[l]);
          else {
            const x = [o];
            v(l, e.k) && (l.value = x), e.k && (u[e.k] = x);
          }
        } else _ ? (u[l] = r, y(l) && (c[l] = r)) : m && (v(l, e.k) && (l.value = r), e.k && (u[e.k] = r));
      };
      if (r) {
        const f = () => {
          p(), As.delete(e);
        };
        f.id = -1, As.set(e, f), Ke(f, n);
      } else
        Do(e), p();
    }
  }
}
function Do(e) {
  const t = As.get(e);
  t && (t.flags |= 8, As.delete(e));
}
Ws().requestIdleCallback;
Ws().cancelIdleCallback;
const Bn = (e) => !!e.type.__asyncLoader, ro = (e) => e.type.__isKeepAlive;
function zu(e, t) {
  Ha(e, "a", t);
}
function Mu(e, t) {
  Ha(e, "da", t);
}
function Ha(e, t, n = We) {
  const s = e.__wdc || (e.__wdc = () => {
    let i = n;
    for (; i; ) {
      if (i.isDeactivated)
        return;
      i = i.parent;
    }
    return e();
  });
  if (Qn(t, s, n), n) {
    let i = n.parent;
    for (; i && i.parent; )
      ro(i.parent.vnode) && ju(s, t, n, i), i = i.parent;
  }
}
function ju(e, t, n, s) {
  const i = Qn(
    t,
    e,
    s,
    !0
    /* prepend */
  ), o = Qn(
    "um",
    () => Yi(s[t], i),
    n
  );
  o.flags = 16;
}
function Qn(e, t, n = We, s = !1) {
  if (n) {
    const i = n[e] || (n[e] = []), o = t.__weh || (t.__weh = (...r) => {
      Ct();
      const a = as(n), l = ht(t, n, e, r);
      return a(), Tt(), l;
    });
    return s ? i.unshift(o) : i.push(o), o;
  }
}
const Zt = (e) => (t, n = We) => {
  (!ts || e === "sp") && Qn(e, (...s) => t(...s), n);
}, Ru = Zt("bm"), Ga = Zt("m"), Du = Zt(
  "bu"
), Nu = Zt("u"), Zu = Zt(
  "bum"
), Fu = Zt("um"), Lu = Zt(
  "sp"
), Uu = Zt("rtg"), Bu = Zt("rtc");
function Ku(e, t = We) {
  Qn("ec", e, t);
}
const Vu = /* @__PURE__ */ Symbol.for("v-ndc");
function ze(e, t, n, s) {
  let i;
  const o = n, r = Y(e);
  if (r || xe(e)) {
    const a = r && /* @__PURE__ */ Dt(e);
    let l = !1, d = !1;
    a && (l = !/* @__PURE__ */ tt(e), d = /* @__PURE__ */ ft(e), e = Hs(e)), i = new Array(e.length);
    for (let u = 0, c = e.length; u < c; u++)
      i[u] = t(
        l ? d ? Wt(nt(e[u])) : nt(e[u]) : e[u],
        u,
        void 0,
        o
      );
  } else if (typeof e == "number")
    if (!Number.isInteger(e) || e < 0)
      i = [];
    else {
      i = new Array(e);
      for (let a = 0; a < e; a++)
        i[a] = t(a + 1, a, void 0, o);
    }
  else if (pe(e))
    if (e[Symbol.iterator])
      i = Array.from(
        e,
        (a, l) => t(a, l, void 0, o)
      );
    else {
      const a = Object.keys(e);
      i = new Array(a.length);
      for (let l = 0, d = a.length; l < d; l++) {
        const u = a[l];
        i[l] = t(e[u], u, l, o);
      }
    }
  else
    i = [];
  return i;
}
const zi = (e) => e ? gl(e) ? qs(e) : zi(e.parent) : null, Kn = (
  // Move PURE marker to new line to workaround compiler discarding it
  // due to type annotation
  /* @__PURE__ */ je(/* @__PURE__ */ Object.create(null), {
    $: (e) => e,
    $el: (e) => e.vnode.el,
    $data: (e) => e.data,
    $props: (e) => e.props,
    $attrs: (e) => e.attrs,
    $slots: (e) => e.slots,
    $refs: (e) => e.refs,
    $parent: (e) => zi(e.parent),
    $root: (e) => zi(e.root),
    $host: (e) => e.ce,
    $emit: (e) => e.emit,
    $options: (e) => Xa(e),
    $forceUpdate: (e) => e.f || (e.f = () => {
      oo(e.update);
    }),
    $nextTick: (e) => e.n || (e.n = Na.bind(e.proxy)),
    $watch: (e) => Iu.bind(e)
  })
), fi = (e, t) => e !== ge && !e.__isScriptSetup && ae(e, t), Ju = {
  get({ _: e }, t) {
    if (t === "__v_skip")
      return !0;
    const { ctx: n, setupState: s, data: i, props: o, accessCache: r, type: a, appContext: l } = e;
    if (t[0] !== "$") {
      const h = r[t];
      if (h !== void 0)
        switch (h) {
          case 1:
            return s[t];
          case 2:
            return i[t];
          case 4:
            return n[t];
          case 3:
            return o[t];
        }
      else {
        if (fi(s, t))
          return r[t] = 1, s[t];
        if (i !== ge && ae(i, t))
          return r[t] = 2, i[t];
        if (ae(o, t))
          return r[t] = 3, o[t];
        if (n !== ge && ae(n, t))
          return r[t] = 4, n[t];
        Mi && (r[t] = 0);
      }
    }
    const d = Kn[t];
    let u, c;
    if (d)
      return t === "$attrs" && Ne(e.attrs, "get", ""), d(e);
    if (
      // css module (injected by vue-loader)
      (u = a.__cssModules) && (u = u[t])
    )
      return u;
    if (n !== ge && ae(n, t))
      return r[t] = 4, n[t];
    if (
      // global properties
      c = l.config.globalProperties, ae(c, t)
    )
      return c[t];
  },
  set({ _: e }, t, n) {
    const { data: s, setupState: i, ctx: o } = e;
    return fi(i, t) ? (i[t] = n, !0) : s !== ge && ae(s, t) ? (s[t] = n, !0) : ae(e.props, t) || t[0] === "$" && t.slice(1) in e ? !1 : (o[t] = n, !0);
  },
  has({
    _: { data: e, setupState: t, accessCache: n, ctx: s, appContext: i, props: o, type: r }
  }, a) {
    let l;
    return !!(n[a] || e !== ge && a[0] !== "$" && ae(e, a) || fi(t, a) || ae(o, a) || ae(s, a) || ae(Kn, a) || ae(i.config.globalProperties, a) || (l = r.__cssModules) && l[a]);
  },
  defineProperty(e, t, n) {
    return n.get != null ? e._.accessCache[t] = 0 : ae(n, "value") && this.set(e, t, n.value, null), Reflect.defineProperty(e, t, n);
  }
};
function No(e) {
  return Y(e) ? e.reduce(
    (t, n) => (t[n] = null, t),
    {}
  ) : e;
}
let Mi = !0;
function Wu(e) {
  const t = Xa(e), n = e.proxy, s = e.ctx;
  Mi = !1, t.beforeCreate && Zo(t.beforeCreate, e, "bc");
  const {
    // state
    data: i,
    computed: o,
    methods: r,
    watch: a,
    provide: l,
    inject: d,
    // lifecycle
    created: u,
    beforeMount: c,
    mounted: h,
    beforeUpdate: y,
    updated: v,
    activated: _,
    deactivated: m,
    beforeDestroy: p,
    beforeUnmount: f,
    destroyed: x,
    unmounted: F,
    render: B,
    renderTracked: k,
    renderTriggered: z,
    errorCaptured: L,
    serverPrefetch: W,
    // public API
    expose: ne,
    inheritAttrs: ue,
    // assets
    components: ie,
    directives: we,
    filters: st
  } = t;
  if (d && Hu(d, s, null), r)
    for (const Z in r) {
      const A = r[Z];
      q(A) && (s[Z] = A.bind(n));
    }
  if (i) {
    const Z = i.call(n, n);
    pe(Z) && (e.data = /* @__PURE__ */ Yn(Z));
  }
  if (Mi = !0, o)
    for (const Z in o) {
      const A = o[Z], $e = q(A) ? A.bind(n, n) : q(A.get) ? A.get.bind(n, n) : xt, me = !q(A) && q(A.set) ? A.set.bind(n) : xt, Te = Pe({
        get: $e,
        set: me
      });
      Object.defineProperty(s, Z, {
        enumerable: !0,
        configurable: !0,
        get: () => Te.value,
        set: (de) => Te.value = de
      });
    }
  if (a)
    for (const Z in a)
      Ya(a[Z], s, n, Z);
  if (l) {
    const Z = q(l) ? l.call(n) : l;
    Reflect.ownKeys(Z).forEach((A) => {
      Ou(A, Z[A]);
    });
  }
  u && Zo(u, e, "c");
  function se(Z, A) {
    Y(A) ? A.forEach(($e) => Z($e.bind(n))) : A && Z(A.bind(n));
  }
  if (se(Ru, c), se(Ga, h), se(Du, y), se(Nu, v), se(zu, _), se(Mu, m), se(Ku, L), se(Bu, k), se(Uu, z), se(Zu, f), se(Fu, F), se(Lu, W), Y(ne))
    if (ne.length) {
      const Z = e.exposed || (e.exposed = {});
      ne.forEach((A) => {
        Object.defineProperty(Z, A, {
          get: () => n[A],
          set: ($e) => n[A] = $e,
          enumerable: !0
        });
      });
    } else e.exposed || (e.exposed = {});
  B && e.render === xt && (e.render = B), ue != null && (e.inheritAttrs = ue), ie && (e.components = ie), we && (e.directives = we), W && Wa(e);
}
function Hu(e, t, n = xt) {
  Y(e) && (e = ji(e));
  for (const s in e) {
    const i = e[s];
    let o;
    pe(i) ? "default" in i ? o = ks(
      i.from || s,
      i.default,
      !0
    ) : o = ks(i.from || s) : o = ks(i), /* @__PURE__ */ Ze(o) ? Object.defineProperty(t, s, {
      enumerable: !0,
      configurable: !0,
      get: () => o.value,
      set: (r) => o.value = r
    }) : t[s] = o;
  }
}
function Zo(e, t, n) {
  ht(
    Y(e) ? e.map((s) => s.bind(t.proxy)) : e.bind(t.proxy),
    t,
    n
  );
}
function Ya(e, t, n, s) {
  let i = s.includes(".") ? Va(n, s) : () => n[s];
  if (xe(e)) {
    const o = t[e];
    q(o) && Ss(i, o);
  } else if (q(e))
    Ss(i, e.bind(n));
  else if (pe(e))
    if (Y(e))
      e.forEach((o) => Ya(o, t, n, s));
    else {
      const o = q(e.handler) ? e.handler.bind(n) : t[e.handler];
      q(o) && Ss(i, o, e);
    }
}
function Xa(e) {
  const t = e.type, { mixins: n, extends: s } = t, {
    mixins: i,
    optionsCache: o,
    config: { optionMergeStrategies: r }
  } = e.appContext, a = o.get(t);
  let l;
  return a ? l = a : !i.length && !n && !s ? l = t : (l = {}, i.length && i.forEach(
    (d) => Ps(l, d, r, !0)
  ), Ps(l, t, r)), pe(t) && o.set(t, l), l;
}
function Ps(e, t, n, s = !1) {
  const { mixins: i, extends: o } = t;
  o && Ps(e, o, n, !0), i && i.forEach(
    (r) => Ps(e, r, n, !0)
  );
  for (const r in t)
    if (!(s && r === "expose")) {
      const a = Gu[r] || n && n[r];
      e[r] = a ? a(e[r], t[r]) : t[r];
    }
  return e;
}
const Gu = {
  data: Fo,
  props: Lo,
  emits: Lo,
  // objects
  methods: zn,
  computed: zn,
  // lifecycle
  beforeCreate: Ue,
  created: Ue,
  beforeMount: Ue,
  mounted: Ue,
  beforeUpdate: Ue,
  updated: Ue,
  beforeDestroy: Ue,
  beforeUnmount: Ue,
  destroyed: Ue,
  unmounted: Ue,
  activated: Ue,
  deactivated: Ue,
  errorCaptured: Ue,
  serverPrefetch: Ue,
  // assets
  components: zn,
  directives: zn,
  // watch
  watch: Xu,
  // provide / inject
  provide: Fo,
  inject: Yu
};
function Fo(e, t) {
  return t ? e ? function() {
    return je(
      q(e) ? e.call(this, this) : e,
      q(t) ? t.call(this, this) : t
    );
  } : t : e;
}
function Yu(e, t) {
  return zn(ji(e), ji(t));
}
function ji(e) {
  if (Y(e)) {
    const t = {};
    for (let n = 0; n < e.length; n++)
      t[e[n]] = e[n];
    return t;
  }
  return e;
}
function Ue(e, t) {
  return e ? [...new Set([].concat(e, t))] : t;
}
function zn(e, t) {
  return e ? je(/* @__PURE__ */ Object.create(null), e, t) : t;
}
function Lo(e, t) {
  return e ? Y(e) && Y(t) ? [.../* @__PURE__ */ new Set([...e, ...t])] : je(
    /* @__PURE__ */ Object.create(null),
    No(e),
    No(t ?? {})
  ) : t;
}
function Xu(e, t) {
  if (!e) return t;
  if (!t) return e;
  const n = je(/* @__PURE__ */ Object.create(null), e);
  for (const s in t)
    n[s] = Ue(e[s], t[s]);
  return n;
}
function Qa() {
  return {
    app: null,
    config: {
      isNativeTag: ua,
      performance: !1,
      globalProperties: {},
      optionMergeStrategies: {},
      errorHandler: void 0,
      warnHandler: void 0,
      compilerOptions: {}
    },
    mixins: [],
    components: {},
    directives: {},
    provides: /* @__PURE__ */ Object.create(null),
    optionsCache: /* @__PURE__ */ new WeakMap(),
    propsCache: /* @__PURE__ */ new WeakMap(),
    emitsCache: /* @__PURE__ */ new WeakMap()
  };
}
let Qu = 0;
function qu(e, t) {
  return function(s, i = null) {
    q(s) || (s = je({}, s)), i != null && !pe(i) && (i = null);
    const o = Qa(), r = /* @__PURE__ */ new WeakSet(), a = [];
    let l = !1;
    const d = o.app = {
      _uid: Qu++,
      _component: s,
      _props: i,
      _container: null,
      _context: o,
      _instance: null,
      version: Pd,
      get config() {
        return o.config;
      },
      set config(u) {
      },
      use(u, ...c) {
        return r.has(u) || (u && q(u.install) ? (r.add(u), u.install(d, ...c)) : q(u) && (r.add(u), u(d, ...c))), d;
      },
      mixin(u) {
        return o.mixins.includes(u) || o.mixins.push(u), d;
      },
      component(u, c) {
        return c ? (o.components[u] = c, d) : o.components[u];
      },
      directive(u, c) {
        return c ? (o.directives[u] = c, d) : o.directives[u];
      },
      mount(u, c, h) {
        if (!l) {
          const y = d._ceVNode || Et(s, i);
          return y.appContext = o, h === !0 ? h = "svg" : h === !1 && (h = void 0), e(y, u, h), l = !0, d._container = u, u.__vue_app__ = d, qs(y.component);
        }
      },
      onUnmount(u) {
        a.push(u);
      },
      unmount() {
        l && (ht(
          a,
          d._instance,
          16
        ), e(null, d._container), delete d._container.__vue_app__);
      },
      provide(u, c) {
        return o.provides[u] = c, d;
      },
      runWithContext(u) {
        const c = yn;
        yn = d;
        try {
          return u();
        } finally {
          yn = c;
        }
      }
    };
    return d;
  };
}
let yn = null;
const ed = (e, t) => t === "modelValue" || t === "model-value" ? e.modelModifiers : e[`${t}Modifiers`] || e[`${ut(t)}Modifiers`] || e[`${fn(t)}Modifiers`];
function td(e, t, ...n) {
  if (e.isUnmounted) return;
  const s = e.vnode.props || ge;
  let i = n;
  const o = t.startsWith("update:"), r = o && ed(s, t.slice(7));
  r && (r.trim && (i = n.map((u) => xe(u) ? u.trim() : u)), r.number && (i = i.map(is)));
  let a, l = s[a = oi(t)] || // also try camelCase event handler (#2249)
  s[a = oi(ut(t))];
  !l && o && (l = s[a = oi(fn(t))]), l && ht(
    l,
    e,
    6,
    i
  );
  const d = s[a + "Once"];
  if (d) {
    if (!e.emitted)
      e.emitted = {};
    else if (e.emitted[a])
      return;
    e.emitted[a] = !0, ht(
      d,
      e,
      6,
      i
    );
  }
}
const nd = /* @__PURE__ */ new WeakMap();
function qa(e, t, n = !1) {
  const s = n ? nd : t.emitsCache, i = s.get(e);
  if (i !== void 0)
    return i;
  const o = e.emits;
  let r = {}, a = !1;
  if (!q(e)) {
    const l = (d) => {
      const u = qa(d, t, !0);
      u && (a = !0, je(r, u));
    };
    !n && t.mixins.length && t.mixins.forEach(l), e.extends && l(e.extends), e.mixins && e.mixins.forEach(l);
  }
  return !o && !a ? (pe(e) && s.set(e, null), null) : (Y(o) ? o.forEach((l) => r[l] = null) : je(r, o), pe(e) && s.set(e, r), r);
}
function Xs(e, t) {
  return !e || !Ks(t) ? !1 : (t = t.slice(2), t = t === "Once" ? t : t.replace(/Once$/, ""), ae(e, t[0].toLowerCase() + t.slice(1)) || ae(e, fn(t)) || ae(e, t));
}
function Uo(e) {
  const {
    type: t,
    vnode: n,
    proxy: s,
    withProxy: i,
    propsOptions: [o],
    slots: r,
    attrs: a,
    emit: l,
    render: d,
    renderCache: u,
    props: c,
    data: h,
    setupState: y,
    ctx: v,
    inheritAttrs: _
  } = e, m = Is(e);
  let p, f;
  try {
    if (n.shapeFlag & 4) {
      const F = i || s, B = F;
      p = wt(
        d.call(
          B,
          F,
          u,
          c,
          y,
          h,
          v
        )
      ), f = a;
    } else {
      const F = t;
      p = wt(
        F.length > 1 ? F(
          c,
          { attrs: a, slots: r, emit: l }
        ) : F(
          c,
          null
        )
      ), f = t.props ? a : sd(a);
    }
  } catch (F) {
    ln.length = 0, Gs(F, e, 1), p = Et(pt);
  }
  let x = p;
  if (f && _ !== !1) {
    const F = Object.keys(f), { shapeFlag: B } = x;
    F.length && B & 7 && (o && F.some(Vs) && (f = id(
      f,
      o
    )), x = $n(x, f, !1, !0));
  }
  if (n.dirs && (x = $n(x, null, !1, !0), x.dirs = x.dirs ? x.dirs.concat(n.dirs) : n.dirs), n.transition) {
    const F = Ys(x.type) && Ja(x) || x;
    Ln(F, n.transition);
  }
  return p = x, Is(m), p;
}
function el(e, t = !0) {
  let n;
  for (let s = 0; s < e.length; s++) {
    const i = e[s];
    if (co(i)) {
      if (i.type !== pt || i.children === "v-if") {
        if (n)
          return;
        n = i;
      }
    } else
      return;
  }
  return n;
}
const sd = (e) => {
  let t;
  for (const n in e)
    (n === "class" || n === "style" || Ks(n)) && ((t || (t = {}))[n] = e[n]);
  return t;
}, id = (e, t) => {
  const n = {};
  for (const s in e)
    (!Vs(s) || !(s.slice(9) in t)) && (n[s] = e[s]);
  return n;
};
function od(e, t, n) {
  const { props: s, children: i, component: o } = e, { props: r, children: a, patchFlag: l } = t, d = o.emitsOptions;
  if (t.dirs || t.transition)
    return !0;
  if (n && l >= 0) {
    if (l & 1024)
      return !0;
    if (l & 16)
      return s ? Bo(s, r, d) : !!r;
    if (l & 8) {
      const u = t.dynamicProps;
      for (let c = 0; c < u.length; c++) {
        const h = u[c];
        if (tl(r, s, h) && !Xs(d, h))
          return !0;
      }
    }
  } else
    return (i || a) && (!a || !a.$stable) ? !0 : s === r ? !1 : s ? r ? Bo(s, r, d) : !0 : !!r;
  return !1;
}
function Bo(e, t, n) {
  const s = Object.keys(t);
  if (s.length !== Object.keys(e).length)
    return !0;
  for (let i = 0; i < s.length; i++) {
    const o = s[i];
    if (!ae(e, o) || tl(t, e, o) && !Xs(n, o))
      return !0;
  }
  return !1;
}
function tl(e, t, n) {
  const s = e[n], i = t[n];
  return n === "style" && pe(s) && pe(i) ? !Jt(s, i) : s !== i;
}
function rd({ vnode: e, parent: t, suspense: n }, s) {
  for (; t; ) {
    const i = t.subTree;
    if (i.suspense && i.suspense.activeBranch === e && (i.suspense.vnode.el = i.el = s, e = i), i === e)
      (e = t.vnode).el = s, t = t.parent;
    else
      break;
  }
  n && n.activeBranch === e && (n.vnode.el = s);
}
const nl = {}, sl = () => Object.create(nl), il = (e) => Object.getPrototypeOf(e) === nl;
function ad(e, t, n, s = !1) {
  const i = {}, o = sl();
  e.propsDefaults = /* @__PURE__ */ Object.create(null), ol(e, t, i, o);
  for (const r in e.propsOptions[0])
    r in i || (i[r] = void 0);
  n ? e.props = s ? i : /* @__PURE__ */ hu(i) : e.type.props ? e.props = i : e.props = o, e.attrs = o;
}
function ld(e, t, n, s) {
  const {
    props: i,
    attrs: o,
    vnode: { patchFlag: r }
  } = e, a = /* @__PURE__ */ le(i), [l] = e.propsOptions;
  let d = !1;
  if (
    // always force full diff in dev
    // - #1942 if hmr is enabled with sfc component
    // - vite#872 non-sfc component used by sfc component
    (s || r > 0) && !(r & 16)
  ) {
    if (r & 8) {
      const u = e.vnode.dynamicProps;
      for (let c = 0; c < u.length; c++) {
        let h = u[c];
        if (Xs(e.emitsOptions, h))
          continue;
        const y = t[h];
        if (l)
          if (ae(o, h))
            y !== o[h] && (o[h] = y, d = !0);
          else {
            const v = ut(h);
            i[v] = Ri(
              l,
              a,
              v,
              y,
              e,
              !1
            );
          }
        else
          y !== o[h] && (o[h] = y, d = !0);
      }
    }
  } else {
    ol(e, t, i, o) && (d = !0);
    let u;
    for (const c in a)
      (!t || // for camelCase
      !ae(t, c) && // it's possible the original props was passed in as kebab-case
      // and converted to camelCase (#955)
      ((u = fn(c)) === c || !ae(t, u))) && (l ? n && // for camelCase
      (n[c] !== void 0 || // for kebab-case
      n[u] !== void 0) && (i[c] = Ri(
        l,
        a,
        c,
        void 0,
        e,
        !0
      )) : delete i[c]);
    if (o !== a)
      for (const c in o)
        (!t || !ae(t, c)) && (delete o[c], d = !0);
  }
  d && jt(e.attrs, "set", "");
}
function ol(e, t, n, s) {
  const [i, o] = e.propsOptions;
  let r = !1, a;
  if (t)
    for (let l in t) {
      if (Nn(l))
        continue;
      const d = t[l];
      let u;
      i && ae(i, u = ut(l)) ? !o || !o.includes(u) ? n[u] = d : (a || (a = {}))[u] = d : Xs(e.emitsOptions, l) || (!(l in s) || d !== s[l]) && (s[l] = d, r = !0);
    }
  if (o) {
    const l = /* @__PURE__ */ le(n), d = a || ge;
    for (let u = 0; u < o.length; u++) {
      const c = o[u];
      n[c] = Ri(
        i,
        l,
        c,
        d[c],
        e,
        !ae(d, c)
      );
    }
  }
  return r;
}
function Ri(e, t, n, s, i, o) {
  const r = e[n];
  if (r != null) {
    const a = ae(r, "default");
    if (a && s === void 0) {
      const l = r.default;
      if (r.type !== Function && !r.skipFactory && q(l)) {
        const { propsDefaults: d } = i;
        if (n in d)
          s = d[n];
        else {
          const u = as(i);
          s = d[n] = l.call(
            null,
            t
          ), u();
        }
      } else
        s = l;
      i.ce && i.ce._setProp(n, s);
    }
    r[
      0
      /* shouldCast */
    ] && (o && !a ? s = !1 : r[
      1
      /* shouldCastTrue */
    ] && (s === "" || s === fn(n)) && (s = !0));
  }
  return s;
}
const cd = /* @__PURE__ */ new WeakMap();
function rl(e, t, n = !1) {
  const s = n ? cd : t.propsCache, i = s.get(e);
  if (i)
    return i;
  const o = e.props, r = {}, a = [];
  let l = !1;
  if (!q(e)) {
    const u = (c) => {
      l = !0;
      const [h, y] = rl(c, t, !0);
      je(r, h), y && a.push(...y);
    };
    !n && t.mixins.length && t.mixins.forEach(u), e.extends && u(e.extends), e.mixins && e.mixins.forEach(u);
  }
  if (!o && !l)
    return pe(e) && s.set(e, on), on;
  if (Y(o))
    for (let u = 0; u < o.length; u++) {
      const c = ut(o[u]);
      Ko(c) && (r[c] = ge);
    }
  else if (o)
    for (const u in o) {
      const c = ut(u);
      if (Ko(c)) {
        const h = o[u], y = r[c] = Y(h) || q(h) ? { type: h } : je({}, h), v = y.type;
        let _ = !1, m = !0;
        if (Y(v))
          for (let p = 0; p < v.length; ++p) {
            const f = v[p], x = q(f) && f.name;
            if (x === "Boolean") {
              _ = !0;
              break;
            } else x === "String" && (m = !1);
          }
        else
          _ = q(v) && v.name === "Boolean";
        y[
          0
          /* shouldCast */
        ] = _, y[
          1
          /* shouldCastTrue */
        ] = m, (_ || ae(y, "default")) && a.push(c);
      }
    }
  const d = [r, a];
  return pe(e) && s.set(e, d), d;
}
function Ko(e) {
  return e[0] !== "$" && !Nn(e);
}
const ao = (e) => e === "_" || e === "_ctx" || e === "$stable", lo = (e) => Y(e) ? e.map(wt) : [wt(e)], ud = (e, t, n) => {
  if (t._n)
    return t;
  const s = Eu((...i) => lo(t(...i)), n);
  return s._c = !1, s;
}, al = (e, t, n) => {
  const s = e._ctx;
  for (const i in e) {
    if (ao(i)) continue;
    const o = e[i];
    if (q(o))
      t[i] = ud(i, o, s);
    else if (o != null) {
      const r = lo(o);
      t[i] = () => r;
    }
  }
}, ll = (e, t) => {
  const n = lo(t);
  e.slots.default = () => n;
}, cl = (e, t, n) => {
  for (const s in t)
    (n || !ao(s)) && (e[s] = t[s]);
}, dd = (e, t, n) => {
  const s = e.slots = sl();
  if (e.vnode.shapeFlag & 32) {
    const i = t._;
    i ? (cl(s, t, n), n && ma(s, "_", i, !0)) : al(t, s);
  } else t && ll(e, t);
}, fd = (e, t, n) => {
  const { vnode: s, slots: i } = e;
  let o = !0, r = ge;
  if (s.shapeFlag & 32) {
    const a = t._;
    a ? n && a === 1 ? o = !1 : cl(i, t, n) : (o = !t.$stable, al(t, i)), r = t;
  } else t && (ll(e, t), r = { default: 1 });
  if (o)
    for (const a in i)
      !ao(a) && r[a] == null && delete i[a];
}, Ke = yd;
function hd(e) {
  return pd(e);
}
function pd(e, t) {
  const n = Ws();
  n.__VUE__ = !0;
  const {
    insert: s,
    remove: i,
    patchProp: o,
    createElement: r,
    createText: a,
    createComment: l,
    setText: d,
    setElementText: u,
    parentNode: c,
    nextSibling: h,
    setScopeId: y = xt,
    insertStaticContent: v
  } = e, _ = (g, $, S, O = null, C = null, T = null, R = void 0, N = null, M = !!$.dynamicChildren) => {
    if (g === $)
      return;
    g && !An(g, $) && (O = Qt(g), de(g, C, T, !0), g = null), $.patchFlag === -2 && (M = !1, $.dynamicChildren = null), $.dynamicChildren && g && g.dynamicChildren && g.dynamicChildren.hasOnce && ($.dynamicChildren === on && ($.dynamicChildren = []), $.dynamicChildren.hasOnce = !0);
    const { type: E, ref: K, shapeFlag: U } = $;
    switch (E) {
      case Qs:
        m(g, $, S, O);
        break;
      case pt:
        p(g, $, S, O);
        break;
      case Jn:
        g == null && f($, S, O, R);
        break;
      case ce:
        ie(
          g,
          $,
          S,
          O,
          C,
          T,
          R,
          N,
          M
        );
        break;
      default:
        U & 1 ? B(
          g,
          $,
          S,
          O,
          C,
          T,
          R,
          N,
          M
        ) : U & 6 ? we(
          g,
          $,
          S,
          O,
          C,
          T,
          R,
          N,
          M
        ) : (U & 64 || U & 128) && E.process(
          g,
          $,
          S,
          O,
          C,
          T,
          R,
          N,
          M,
          Ft
        );
    }
    K != null && C ? Un(K, g && g.ref, T, $ || g, !$) : K == null && g && g.ref != null && Un(g.ref, null, T, g, !0);
  }, m = (g, $, S, O) => {
    if (g == null)
      s(
        $.el = a($.children),
        S,
        O
      );
    else {
      const C = $.el = g.el;
      $.children !== g.children && d(C, $.children);
    }
  }, p = (g, $, S, O) => {
    g == null ? s(
      $.el = l($.children || ""),
      S,
      O
    ) : $.el = g.el;
  }, f = (g, $, S, O) => {
    [g.el, g.anchor] = v(
      g.children,
      $,
      S,
      O,
      g.el,
      g.anchor
    );
  }, x = ({ el: g, anchor: $ }, S, O) => {
    let C;
    for (; g && g !== $; )
      C = h(g), s(g, S, O), g = C;
    s($, S, O);
  }, F = ({ el: g, anchor: $ }) => {
    let S;
    for (; g && g !== $; )
      S = h(g), i(g), g = S;
    i($);
  }, B = (g, $, S, O, C, T, R, N, M) => {
    if ($.type === "svg" ? R = "svg" : $.type === "math" && (R = "mathml"), g == null)
      k(
        $,
        S,
        O,
        C,
        T,
        R,
        N,
        M
      );
    else {
      const E = g.el && g.el._isVueCE ? g.el : null;
      try {
        E && E._beginPatch(), W(
          g,
          $,
          C,
          T,
          R,
          N,
          M
        );
      } finally {
        E && E._endPatch();
      }
    }
  }, k = (g, $, S, O, C, T, R, N) => {
    let M, E;
    const { props: K, shapeFlag: U, transition: H, dirs: Q } = g;
    if (M = g.el = r(
      g.type,
      T,
      K && K.is,
      K
    ), U & 8 ? u(M, g.children) : U & 16 && L(
      g.children,
      M,
      null,
      O,
      C,
      hi(g, T),
      R,
      N
    ), Q && qt(g, null, O, "created"), z(M, g, g.scopeId, R, O), K) {
      for (const _e in K)
        _e !== "value" && !Nn(_e) && o(M, _e, null, K[_e], T, O);
      "value" in K && o(M, "value", null, K.value, T), (E = K.onVnodeBeforeMount) && gt(E, O, g);
    }
    Q && qt(g, null, O, "beforeMount");
    const re = md(C, H);
    re ? H.beforeEnter(M) : H && !H.persisted && (M[gd] = !0), s(M, $, S), ((E = K && K.onVnodeMounted) || re || Q) && Ke(() => {
      try {
        E && gt(E, O, g), re && H.enter(M), Q && qt(g, null, O, "mounted");
      } finally {
      }
    }, C);
  }, z = (g, $, S, O, C) => {
    if (S && y(g, S), O)
      for (let T = 0; T < O.length; T++)
        y(g, O[T]);
    if (C) {
      let T = C.subTree;
      if ($ === T || fl(T.type) && (T.ssContent === $ || T.ssFallback === $)) {
        const R = C.vnode;
        z(
          g,
          R,
          R.scopeId,
          R.slotScopeIds,
          C.parent
        );
      }
    }
  }, L = (g, $, S, O, C, T, R, N, M = 0) => {
    for (let E = M; E < g.length; E++) {
      const K = g[E] = N ? $t(g[E]) : wt(g[E]);
      _(
        null,
        K,
        $,
        S,
        O,
        C,
        T,
        R,
        N
      );
    }
  }, W = (g, $, S, O, C, T, R) => {
    const N = $.el = g.el;
    let { patchFlag: M, dynamicChildren: E, dirs: K } = $;
    M |= g.patchFlag & 16;
    const U = g.props || ge, H = $.props || ge;
    let Q;
    if (S && en(S, !1), (Q = H.onVnodeBeforeUpdate) && gt(Q, S, $, g), K && qt($, g, S, "beforeUpdate"), S && en(S, !0), // #6385 the old vnode may be a user-wrapped non-isomorphic block
    // Force full diff when block metadata is unstable.
    E && (!g.dynamicChildren || g.dynamicChildren.length !== E.length) && (M = 0, R = !1, E = null), (U.innerHTML && H.innerHTML == null || U.textContent && H.textContent == null) && u(N, ""), E ? ne(
      g.dynamicChildren,
      E,
      N,
      S,
      O,
      hi($, C),
      T
    ) : R || A(
      g,
      $,
      N,
      null,
      S,
      O,
      hi($, C),
      T,
      !1
    ), M > 0) {
      if (M & 16)
        ue(N, U, H, S, C);
      else if (M & 2 && U.class !== H.class && o(N, "class", null, H.class, C), M & 4 && o(N, "style", U.style, H.style, C), M & 8) {
        const re = $.dynamicProps;
        for (let _e = 0; _e < re.length; _e++) {
          const he = re[_e], Ie = U[he], Re = H[he];
          (Re !== Ie || he === "value") && o(N, he, Ie, Re, C, S);
        }
      }
      M & 1 && g.children !== $.children && u(N, $.children);
    } else !R && E == null && ue(N, U, H, S, C);
    ((Q = H.onVnodeUpdated) || K) && Ke(() => {
      Q && gt(Q, S, $, g), K && qt($, g, S, "updated");
    }, O);
  }, ne = (g, $, S, O, C, T, R) => {
    for (let N = 0; N < $.length; N++) {
      const M = g[N], E = $[N], K = M.el || Vn(M), U = (
        // oldVNode may be an errored async setup() component inside Suspense
        // which will not have a mounted element
        K && // - In the case of a Fragment, we need to provide the actual parent
        // of the Fragment itself so it can move its children.
        (M.type === ce || // - In the case of different nodes, there is going to be a replacement
        // which also requires the correct parent container
        !An(M, E) || // - In the case of a component, it could contain anything.
        M.shapeFlag & 198) ? c(K) : (
          // In other cases, the parent container is not actually used so we
          // just pass the block element here to avoid a DOM parentNode call.
          S
        )
      );
      _(
        M,
        E,
        U,
        null,
        O,
        C,
        T,
        R,
        !0
      );
    }
  }, ue = (g, $, S, O, C) => {
    if ($ !== S) {
      if ($ !== ge)
        for (const T in $)
          !Nn(T) && !(T in S) && o(
            g,
            T,
            $[T],
            null,
            C,
            O
          );
      for (const T in S) {
        if (Nn(T)) continue;
        const R = S[T], N = $[T];
        R !== N && T !== "value" && o(g, T, N, R, C, O);
      }
      "value" in S && o(g, "value", $.value, S.value, C);
    }
  }, ie = (g, $, S, O, C, T, R, N, M) => {
    const E = $.el = g ? g.el : a(""), K = $.anchor = g ? g.anchor : a("");
    let { patchFlag: U, dynamicChildren: H, slotScopeIds: Q } = $;
    Q && (N = N ? N.concat(Q) : Q), g == null ? (s(E, S, O), s(K, S, O), L(
      // #10007
      // such fragment like `<></>` will be compiled into
      // a fragment which doesn't have a children.
      // In this case fallback to an empty array
      $.children || [],
      S,
      K,
      C,
      T,
      R,
      N,
      M
    )) : U > 0 && U & 64 && H && // #2715 the previous fragment could've been a BAILed one as a result
    // of renderSlot() with no valid children
    g.dynamicChildren && g.dynamicChildren.length === H.length ? (ne(
      g.dynamicChildren,
      H,
      S,
      C,
      T,
      R,
      N
    ), // #2080 if the stable fragment has a key, it's a <template v-for> that may
    //  get moved around. Make sure all root level vnodes inherit el.
    // #2134 or if it's a component root, it may also get moved around
    // as the component is being moved.
    ($.key != null || C && $ === C.subTree) && ul(
      g,
      $,
      !0
      /* shallow */
    )) : A(
      g,
      $,
      S,
      K,
      C,
      T,
      R,
      N,
      M
    );
  }, we = (g, $, S, O, C, T, R, N, M) => {
    $.slotScopeIds = N, g == null ? $.shapeFlag & 512 ? C.ctx.activate(
      $,
      S,
      O,
      R,
      M
    ) : st(
      $,
      S,
      O,
      C,
      T,
      R,
      M
    ) : oe(g, $, M);
  }, st = (g, $, S, O, C, T, R) => {
    const N = g.component = xd(
      g,
      O,
      C
    );
    if (ro(g) && (N.ctx.renderer = Ft), Od(N, !1, R), N.asyncDep) {
      if (C && C.registerDep(
        N,
        se,
        R,
        T
      ), !g.el) {
        const M = N.subTree = Et(pt);
        p(null, M, $, S), g.placeholder = M.el;
      }
    } else
      se(
        N,
        g,
        $,
        S,
        C,
        T,
        R
      );
  }, oe = (g, $, S) => {
    const O = $.component = g.component;
    if (od(g, $, S))
      if (O.asyncDep && !O.asyncResolved) {
        $.el = g.el, $.placeholder = g.placeholder, Z(O, $, S);
        return;
      } else
        O.next = $, O.update();
    else
      $.el = g.el, $.placeholder = g.placeholder, O.vnode = $;
  }, se = (g, $, S, O, C, T, R) => {
    const N = () => {
      if (g.isMounted) {
        let { next: U, bu: H, u: Q, parent: re, vnode: _e } = g;
        {
          const mt = dl(g);
          if (mt) {
            U && (U.el = _e.el, Z(g, U, R)), mt.asyncDep.then(() => {
              const At = () => {
                g.job.flags & 8 || (C && C.pendingBranch ? Ke(At, C) : E());
              };
              At.flags = 48, Ke(At, C);
            });
            return;
          }
        }
        let he = U, Ie;
        en(g, !1), U ? (U.el = _e.el, Z(g, U, R)) : U = _e, H && $s(H), (Ie = U.props && U.props.onVnodeBeforeUpdate) && gt(Ie, re, U, _e), en(g, !0);
        const Re = Uo(g), lt = g.subTree;
        g.subTree = Re, _(
          lt,
          Re,
          // parent may have changed if it's in a teleport. a root that is a
          // pending async component only has its placeholder comment
          c(
            lt.el || Vn(lt)
          ),
          // anchor may have changed if it's in a fragment
          Qt(lt),
          g,
          C,
          T
        ), U.el = Re.el, he === null && rd(g, Re.el), Q && Ke(Q, C), (Ie = U.props && U.props.onVnodeUpdated) && Ke(
          () => gt(Ie, re, U, _e),
          C
        );
      } else {
        let U;
        const { el: H, props: Q } = $, { bm: re, m: _e, parent: he, root: Ie, type: Re } = g, lt = Bn($);
        en(g, !1), re && $s(re), !lt && (U = Q && Q.onVnodeBeforeMount) && gt(U, he, $), en(g, !0);
        {
          Ie.ce && Ie.ce._hasShadowRoot() && Ie.ce._injectChildStyle(
            Re,
            g.parent ? g.parent.type : void 0
          );
          const mt = g.subTree = Uo(g);
          _(
            null,
            mt,
            S,
            O,
            g,
            C,
            T
          ), $.el = mt.el;
        }
        if (_e && Ke(_e, C), !lt && (U = Q && Q.onVnodeMounted)) {
          const mt = $;
          Ke(
            () => gt(U, he, mt),
            C
          );
        }
        ($.shapeFlag & 256 || he && Bn(he.vnode) && he.vnode.shapeFlag & 256) && g.a && Ke(g.a, C), g.isMounted = !0, $ = S = O = null;
      }
    };
    g.scope.on();
    const M = g.effect = new wa(N);
    g.scope.off();
    const E = g.update = M.run.bind(M), K = g.job = M.runIfDirty.bind(M);
    K.i = g, K.id = g.uid, M.scheduler = () => oo(K), en(g, !0), E();
  }, Z = (g, $, S) => {
    $.component = g;
    const O = g.vnode.props;
    g.vnode = $, g.next = null, ld(g, $.props, O, S), fd(g, $.children, S), Ct(), Fa(g), Tt();
  }, A = (g, $, S, O, C, T, R, N, M = !1) => {
    const E = g && g.children, K = g ? g.shapeFlag : 0, U = $.children, { patchFlag: H, shapeFlag: Q } = $;
    if (H > 0) {
      if (H & 128) {
        me(
          E,
          U,
          S,
          O,
          C,
          T,
          R,
          N,
          M
        );
        return;
      } else if (H & 256) {
        $e(
          E,
          U,
          S,
          O,
          C,
          T,
          R,
          N,
          M
        );
        return;
      }
    }
    Q & 8 ? (K & 16 && He(E, C, T), U !== E && u(S, U)) : K & 16 ? Q & 16 ? me(
      E,
      U,
      S,
      O,
      C,
      T,
      R,
      N,
      M
    ) : He(E, C, T, !0) : (K & 8 && u(S, ""), Q & 16 && L(
      U,
      S,
      O,
      C,
      T,
      R,
      N,
      M
    ));
  }, $e = (g, $, S, O, C, T, R, N, M) => {
    g = g || on, $ = $ || on;
    const E = g.length, K = $.length, U = Math.min(E, K);
    let H;
    for (H = 0; H < U; H++) {
      const Q = $[H] = M ? $t($[H]) : wt($[H]);
      _(
        g[H],
        Q,
        S,
        null,
        C,
        T,
        R,
        N,
        M
      );
    }
    E > K ? He(
      g,
      C,
      T,
      !0,
      !1,
      U
    ) : L(
      $,
      S,
      O,
      C,
      T,
      R,
      N,
      M,
      U
    );
  }, me = (g, $, S, O, C, T, R, N, M) => {
    let E = 0;
    const K = $.length;
    let U = g.length - 1, H = K - 1;
    for (; E <= U && E <= H; ) {
      const Q = g[E], re = $[E] = M ? $t($[E]) : wt($[E]);
      if (An(Q, re))
        _(
          Q,
          re,
          S,
          null,
          C,
          T,
          R,
          N,
          M
        );
      else
        break;
      E++;
    }
    for (; E <= U && E <= H; ) {
      const Q = g[U], re = $[H] = M ? $t($[H]) : wt($[H]);
      if (An(Q, re))
        _(
          Q,
          re,
          S,
          null,
          C,
          T,
          R,
          N,
          M
        );
      else
        break;
      U--, H--;
    }
    if (E > U) {
      if (E <= H) {
        const Q = H + 1, re = Q < K ? $[Q].el : O;
        for (; E <= H; )
          _(
            null,
            $[E] = M ? $t($[E]) : wt($[E]),
            S,
            re,
            C,
            T,
            R,
            N,
            M
          ), E++;
      }
    } else if (E > H)
      for (; E <= U; )
        de(g[E], C, T, !0), E++;
    else {
      const Q = E, re = E, _e = /* @__PURE__ */ new Map();
      for (E = re; E <= H; E++) {
        const Xe = $[E] = M ? $t($[E]) : wt($[E]);
        Xe.key != null && _e.set(Xe.key, E);
      }
      let he, Ie = 0;
      const Re = H - re + 1;
      let lt = !1, mt = 0;
      const At = new Array(Re);
      for (E = 0; E < Re; E++) At[E] = 0;
      for (E = Q; E <= U; E++) {
        const Xe = g[E];
        if (Ie >= Re) {
          de(Xe, C, T, !0);
          continue;
        }
        let _t;
        if (Xe.key != null)
          _t = _e.get(Xe.key);
        else
          for (he = re; he <= H; he++)
            if (At[he - re] === 0 && An(Xe, $[he])) {
              _t = he;
              break;
            }
        _t === void 0 ? de(Xe, C, T, !0) : (At[_t - re] = E + 1, _t >= mt ? mt = _t : lt = !0, _(
          Xe,
          $[_t],
          S,
          null,
          C,
          T,
          R,
          N,
          M
        ), Ie++);
      }
      const xo = lt ? _d(At) : on;
      for (he = xo.length - 1, E = Re - 1; E >= 0; E--) {
        const Xe = re + E, _t = $[Xe], Eo = $[Xe + 1], Oo = Xe + 1 < K ? (
          // #13559, #14173 fallback to el placeholder for unresolved async component
          Eo.el || Vn(Eo)
        ) : O;
        At[E] === 0 ? _(
          null,
          _t,
          S,
          Oo,
          C,
          T,
          R,
          N,
          M
        ) : lt && (he < 0 || E !== xo[he] ? Te(_t, S, Oo, 2) : he--);
      }
    }
  }, Te = (g, $, S, O, C = null) => {
    const { el: T, type: R, transition: N, children: M, shapeFlag: E } = g;
    if (E & 6) {
      Te(g.component.subTree, $, S, O);
      return;
    }
    if (E & 128) {
      g.suspense.move($, S, O);
      return;
    }
    if (E & 64) {
      R.move(g, $, S, Ft);
      return;
    }
    if (R === ce) {
      s(T, $, S);
      for (let U = 0; U < M.length; U++)
        Te(M[U], $, S, O);
      s(g.anchor, $, S);
      return;
    }
    if (R === Jn) {
      x(g, $, S);
      return;
    }
    if (O !== 2 && E & 1 && N)
      if (O === 0)
        N.persisted && !T[di] ? s(T, $, S) : (N.beforeEnter(T), s(T, $, S), Ke(() => N.enter(T), C));
      else {
        const { leave: U, delayLeave: H, afterLeave: Q } = N, re = () => {
          g.ctx.isUnmounted ? i(T) : s(T, $, S);
        }, _e = () => {
          const he = T._isLeaving || !!T[di];
          T._isLeaving && T[di](
            !0
            /* cancelled */
          ), N.persisted && !he ? re() : U(T, () => {
            re(), Q && Q();
          });
        };
        H ? H(T, re, _e) : _e();
      }
    else
      s(T, $, S);
  }, de = (g, $, S, O = !1, C = !1) => {
    const {
      type: T,
      props: R,
      ref: N,
      children: M,
      dynamicChildren: E,
      shapeFlag: K,
      patchFlag: U,
      dirs: H,
      cacheIndex: Q,
      memo: re
    } = g;
    if ((U === -2 || E && E.hasOnce) && (C = !1), N != null && (Ct(), Un(N, null, S, g, !0), Tt()), Q != null && (!g.ctx || g.ctx === $) && ($.renderCache[Q] = void 0), K & 256 && $.ctx.deactivate(g))
      return;
    const _e = K & 1 && H, he = !Bn(g);
    let Ie;
    if (he && (Ie = R && R.onVnodeBeforeUnmount) && gt(Ie, $, g), K & 6)
      ii(g.component, S, O);
    else {
      if (K & 128) {
        g.suspense.unmount(S, O);
        return;
      }
      _e && qt(g, null, $, "beforeUnmount"), K & 64 ? g.type.remove(
        g,
        $,
        S,
        Ft,
        O
      ) : E && // #5154
      // when v-once is used inside a block, setBlockTracking(-1) marks the
      // parent block with hasOnce: true
      // so that it doesn't take the fast path during unmount - otherwise
      // components nested in v-once are never unmounted.
      !E.hasOnce && // #1153: fast path should not be taken for non-stable (v-for) fragments
      (T !== ce || U > 0 && U & 64) ? He(
        E,
        $,
        S,
        !1,
        !0
      ) : (T === ce && U & 384 || !C && K & 16) && He(M, $, S), O && ve(g);
    }
    const Re = re != null && Q == null;
    (he && (Ie = R && R.onVnodeUnmounted) || _e || Re) && Ke(() => {
      Ie && gt(Ie, $, g), _e && qt(g, null, $, "unmounted"), Re && (g.el = null);
    }, S);
  }, ve = (g) => {
    const { type: $, el: S, anchor: O, transition: C } = g, T = $ === ce;
    if (T && !C) {
      Ee(S, O);
      return;
    }
    if ($ === Jn) {
      F(g), C && !C.persisted && C.afterLeave && C.afterLeave();
      return;
    }
    const R = T ? Pi(g) : g, N = () => {
      T ? c(S) && Ee(S, O) : i(S), C && !C.persisted && C.afterLeave && C.afterLeave();
    };
    if (R && R.shapeFlag & 1 && C && !C.persisted) {
      const { leave: M, delayLeave: E } = C, K = R.el, U = () => M(K, N);
      E ? E(K, N, U) : U();
    } else
      N();
  }, Ee = (g, $) => {
    let S;
    for (; g !== $; )
      S = h(g), i(g), g = S;
    i($);
  }, ii = (g, $, S) => {
    const { bum: O, scope: C, job: T, subTree: R, um: N, m: M, a: E } = g;
    Vo(M), Vo(E), O && $s(O), C.stop(), T ? (T.flags |= 8, de(R, g, $, S)) : R && (R.transition = g.vnode.transition, de(R, g, $, S)), N && Ke(N, $);
    const K = () => {
      g.isUnmounted = !0;
    };
    K.flags = 16, Ke(K, $);
  }, He = (g, $, S, O = !1, C = !1, T = 0) => {
    for (let R = T; R < g.length; R++)
      de(g[R], $, S, O, C);
  }, Qt = (g) => {
    if (g.shapeFlag & 6)
      return Qt(g.component.subTree);
    if (g.shapeFlag & 128)
      return g.suspense.next();
    const $ = h(g.anchor || g.el), S = $ && $[Au];
    return S ? h(S) : $;
  }, ls = (g, $, S) => {
    const O = g && $._vnode ? void 0 : g && g.component ? g.component.uid : Sd();
    xu(() => {
      g == null ? $._vnode && de($._vnode, null, null, !0) : _(
        $._vnode || null,
        g,
        $,
        null,
        null,
        null,
        S
      ), $._vnode = g;
    }, O);
  }, Ft = {
    p: _,
    um: de,
    m: Te,
    r: ve,
    mt: st,
    mc: L,
    pc: A,
    pbc: ne,
    n: Qt,
    o: e
  };
  return {
    render: ls,
    hydrate: void 0,
    createApp: qu(ls)
  };
}
function hi({ type: e, props: t }, n) {
  return n === "svg" && e === "foreignObject" || n === "mathml" && e === "annotation-xml" && t && t.encoding && t.encoding.includes("html") ? void 0 : n;
}
function en({ effect: e, job: t }, n) {
  n ? (e.flags |= 32, t.flags |= 4) : (e.flags &= -33, t.flags &= -5);
}
function md(e, t) {
  return (!e || e && !e.pendingBranch) && t && !t.persisted;
}
function ul(e, t, n = !1) {
  const s = e.children, i = t.children;
  if (Y(s) && Y(i))
    for (let o = 0; o < s.length; o++) {
      const r = s[o];
      let a = i[o];
      a.shapeFlag & 1 && !a.dynamicChildren && ((a.patchFlag <= 0 || a.patchFlag === 32) && (a = i[o] = $t(i[o]), a.el = r.el), !n && a.patchFlag !== -2 && ul(r, a)), a.type === Qs && (a.patchFlag === -1 && (a = i[o] = $t(a)), a.el = r.el), a.type === Jn && (a = i[o] = $t(a), a.el = r.el, a.anchor = r.anchor), a.type === pt && !a.el && (a.el = r.el);
    }
}
function _d(e) {
  const t = e.slice(), n = [0];
  let s, i, o, r, a;
  const l = e.length;
  for (s = 0; s < l; s++) {
    const d = e[s];
    if (d !== 0) {
      if (i = n[n.length - 1], e[i] < d) {
        t[s] = i, n.push(s);
        continue;
      }
      for (o = 0, r = n.length - 1; o < r; )
        a = o + r >> 1, e[n[a]] < d ? o = a + 1 : r = a;
      d < e[n[o]] && (o > 0 && (t[s] = n[o - 1]), n[o] = s);
    }
  }
  for (o = n.length, r = n[o - 1]; o-- > 0; )
    n[o] = r, r = t[r];
  return n;
}
function dl(e) {
  const t = e.subTree.component;
  if (t)
    return t.asyncDep && !t.asyncResolved ? t : dl(t);
}
function Vo(e) {
  if (e)
    for (let t = 0; t < e.length; t++)
      e[t].flags |= 8;
}
function Vn(e) {
  if (e.placeholder)
    return e.placeholder;
  const t = e.component;
  if (t)
    return Vn(t.subTree);
  const n = e.suspense;
  return n && n.activeBranch ? Vn(n.activeBranch) : null;
}
const fl = (e) => e.__isSuspense, gd = /* @__PURE__ */ Symbol("_deferredEnter");
function yd(e, t) {
  t && t.pendingBranch ? Y(e) ? t.effects.push(...e) : t.effects.push(e) : Su(e);
}
const ce = /* @__PURE__ */ Symbol.for("v-fgt"), Qs = /* @__PURE__ */ Symbol.for("v-txt"), pt = /* @__PURE__ */ Symbol.for("v-cmt"), Jn = /* @__PURE__ */ Symbol.for("v-stc"), ln = [];
let et = null;
function P(e = !1) {
  ln.push(et = e ? null : []);
}
function hl() {
  ln.pop(), et = ln[ln.length - 1] || null;
}
let qn = 1;
function Jo(e, t = !1) {
  qn += e, e < 0 && et && t && (et.hasOnce = !0);
}
function pl(e) {
  return e.dynamicChildren = qn > 0 ? et || on : null, hl(), qn > 0 && et && et.push(e), e;
}
function j(e, t, n, s, i, o) {
  return pl(
    w(
      e,
      t,
      n,
      s,
      i,
      o,
      !0
    )
  );
}
function gn(e, t, n, s, i) {
  return pl(
    Et(
      e,
      t,
      n,
      s,
      i,
      !0
    )
  );
}
function co(e) {
  return e ? e.__v_isVNode === !0 : !1;
}
function An(e, t) {
  return e.type === t.type && e.key === t.key;
}
const ml = ({ key: e }) => e ?? null, xs = ({
  ref: e,
  ref_key: t,
  ref_for: n
}) => (typeof e == "number" && (e = "" + e), e != null ? xe(e) || /* @__PURE__ */ Ze(e) || q(e) ? { i: rt, r: e, k: t, f: !!n } : e : null);
function w(e, t = null, n = null, s = 0, i = null, o = e === ce ? 0 : 1, r = !1, a = !1) {
  const l = {
    __v_isVNode: !0,
    __v_skip: !0,
    type: e,
    props: t,
    key: t && ml(t),
    ref: t && xs(t),
    scopeId: Ba,
    slotScopeIds: null,
    children: n,
    component: null,
    suspense: null,
    ssContent: null,
    ssFallback: null,
    dirs: null,
    transition: null,
    el: null,
    anchor: null,
    target: null,
    targetStart: null,
    targetAnchor: null,
    staticCount: 0,
    shapeFlag: o,
    patchFlag: s,
    dynamicProps: i,
    dynamicChildren: null,
    appContext: null,
    ctx: rt
  };
  return a ? (zs(l, n), o & 128 && e.normalize(l)) : n && (l.shapeFlag |= xe(n) ? 8 : 16), qn > 0 && // avoid a block node from tracking itself
  !r && // has current parent block
  et && // presence of a patch flag indicates this node needs patching on updates.
  // component nodes also should always be patched, because even if the
  // component doesn't need to update, it needs to persist the instance on to
  // the next vnode so that it can be properly unmounted later.
  (l.patchFlag > 0 || o & 6) && // the EVENTS flag is only for hydration and if it is the only flag, the
  // vnode should not be considered dynamic due to handler caching.
  l.patchFlag !== 32 && et.push(l), l;
}
const Et = vd;
function vd(e, t = null, n = null, s = 0, i = null, o = !1) {
  if ((!e || e === Vu) && (e = pt), co(e)) {
    const a = $n(
      e,
      t,
      !0
      /* mergeRef: true */
    );
    if (n && zs(a, n), qn > 0 && !o && et) {
      const l = a.shapeFlag & 6 ? et.indexOf(e) : -1;
      l > -1 ? et[l] = a : et.push(a);
    }
    return a.patchFlag = -2, a;
  }
  if (Ad(e) && (e = e.__vccOpts), t) {
    t = bd(t);
    let { class: a, style: l } = t;
    a && !xe(a) && (t.class = Ve(a)), pe(l) && (/* @__PURE__ */ io(l) && !Y(l) && (l = je({}, l)), t.style = os(l));
  }
  const r = xe(e) ? 1 : fl(e) ? 128 : Ys(e) ? 64 : pe(e) ? 4 : q(e) ? 2 : 0;
  return w(
    e,
    t,
    n,
    s,
    i,
    r,
    o,
    !0
  );
}
function bd(e) {
  return e ? /* @__PURE__ */ io(e) ? je({}, e) : il(e) ? je({}, e[vl] || e) : e : null;
}
function $n(e, t, n = !1, s = !1) {
  const { props: i, ref: o, patchFlag: r, children: a, transition: l } = e, d = t ? $d(i || {}, t) : i, u = {
    __v_isVNode: !0,
    __v_skip: !0,
    type: e.type,
    props: d,
    key: d && ml(d),
    ref: t && t.ref ? (
      // #2078 in the case of <component :is="vnode" ref="extra"/>
      // if the vnode itself already has a ref, cloneVNode will need to merge
      // the refs so the single vnode can be set on multiple refs
      n && o ? Y(o) ? o.concat(xs(t)) : [o, xs(t)] : xs(t)
    ) : o,
    scopeId: e.scopeId,
    slotScopeIds: e.slotScopeIds,
    children: a,
    target: e.target,
    targetStart: e.targetStart,
    targetAnchor: e.targetAnchor,
    staticCount: e.staticCount,
    shapeFlag: e.shapeFlag,
    // if the vnode is cloned with extra props, we can no longer assume its
    // existing patch flag to be reliable and need to add the FULL_PROPS flag.
    // note: preserve flag for fragments since they use the flag for children
    // fast paths only.
    patchFlag: t && e.type !== ce ? r === -1 ? 16 : r | 16 : r,
    dynamicProps: e.dynamicProps,
    dynamicChildren: e.dynamicChildren,
    appContext: e.appContext,
    dirs: e.dirs,
    transition: l,
    // These should technically only be non-null on mounted VNodes. However,
    // they *should* be copied for kept-alive vnodes. So we just always copy
    // them since them being non-null during a mount doesn't affect the logic as
    // they will simply be overwritten.
    component: e.component,
    suspense: e.suspense,
    ssContent: e.ssContent && $n(e.ssContent),
    ssFallback: e.ssFallback && $n(e.ssFallback),
    placeholder: e.placeholder,
    el: e.el,
    anchor: e.anchor,
    ctx: e.ctx,
    ce: e.ce,
    cacheIndex: e.cacheIndex
  };
  return l && s && Ln(
    u,
    l.clone(u)
  ), u;
}
function De(e = " ", t = 0) {
  return Et(Qs, null, e, t);
}
function wd(e, t) {
  const n = Et(Jn, null, e);
  return n.staticCount = t, n;
}
function ee(e = "", t = !1) {
  return t ? (P(), gn(pt, null, e)) : Et(pt, null, e);
}
function wt(e) {
  return e == null || typeof e == "boolean" ? Et(pt) : Y(e) ? Et(
    ce,
    null,
    // #3666, avoid reference pollution when reusing vnode
    e.slice()
  ) : co(e) ? $t(e) : Et(Qs, null, String(e));
}
function $t(e) {
  return e.el === null && e.patchFlag !== -1 || e.memo ? e : $n(e);
}
function zs(e, t) {
  let n = 0;
  const { shapeFlag: s } = e;
  if (t == null)
    t = null;
  else if (Y(t))
    n = 16;
  else if (typeof t == "object")
    if (s & 65) {
      const i = t.default;
      i && (i._c && (i._d = !1), zs(e, i()), i._c && (i._d = !0));
      return;
    } else {
      n = 32;
      const i = t._;
      !i && !il(t) ? t._ctx = rt : i === 3 && rt && (rt.slots._ === 1 ? t._ = 1 : (t._ = 2, e.patchFlag |= 1024));
    }
  else if (q(t)) {
    if (s & 65) {
      zs(e, { default: t });
      return;
    }
    t = { default: t, _ctx: rt }, n = 32;
  } else
    t = String(t), s & 64 ? (n = 16, t = [De(t)]) : n = 8;
  e.children = t, e.shapeFlag |= n;
}
function $d(...e) {
  const t = {};
  for (let n = 0; n < e.length; n++) {
    const s = e[n];
    for (const i in s)
      if (i === "class")
        t.class !== s.class && (t.class = Ve([t.class, s.class]));
      else if (i === "style")
        t.style = os([t.style, s.style]);
      else if (Ks(i)) {
        const o = t[i], r = s[i];
        r && o !== r && !(Y(o) && o.includes(r)) ? t[i] = o ? [].concat(o, r) : r : r == null && o == null && // mergeProps({ 'onUpdate:modelValue': undefined }) should not retain
        // the model listener.
        !Vs(i) && (t[i] = r);
      } else i !== "" && (t[i] = s[i]);
  }
  return t;
}
function gt(e, t, n, s = null) {
  ht(e, t, 7, [
    n,
    s
  ]);
}
const kd = /* @__PURE__ */ Qa();
let _l = 0;
function Sd() {
  return _l;
}
function xd(e, t, n) {
  const s = e.type, i = (t ? t.appContext : e.appContext) || kd, o = {
    uid: _l++,
    vnode: e,
    type: s,
    parent: t,
    appContext: i,
    root: null,
    // to be immediately set
    next: null,
    subTree: null,
    // will be set synchronously right after creation
    effect: null,
    update: null,
    // will be set synchronously right after creation
    job: null,
    scope: new va(
      !0
      /* detached */
    ),
    render: null,
    proxy: null,
    exposed: null,
    exposeProxy: null,
    withProxy: null,
    provides: t ? t.provides : Object.create(i.provides),
    ids: t ? t.ids : ["", 0, 0],
    accessCache: null,
    renderCache: [],
    // local resolved assets
    components: null,
    directives: null,
    // resolved props and emits options
    propsOptions: rl(s, i),
    emitsOptions: qa(s, i),
    // emit
    emit: null,
    // to be set immediately
    emitted: null,
    // props default value
    propsDefaults: ge,
    // inheritAttrs
    inheritAttrs: s.inheritAttrs,
    // state
    ctx: ge,
    data: ge,
    props: ge,
    attrs: ge,
    slots: ge,
    refs: ge,
    setupState: ge,
    setupContext: null,
    // suspense related
    suspense: n,
    suspenseId: n ? n.pendingId : 0,
    asyncDep: null,
    asyncResolved: !1,
    // lifecycle hooks
    // not using enums here because it results in computed properties
    isMounted: !1,
    isUnmounted: !1,
    isDeactivated: !1,
    bc: null,
    c: null,
    bm: null,
    m: null,
    bu: null,
    u: null,
    um: null,
    bum: null,
    da: null,
    a: null,
    rtg: null,
    rtc: null,
    ec: null,
    sp: null
  };
  return o.ctx = { _: o }, o.root = t ? t.root : o, o.emit = td.bind(null, o), e.ce && e.ce(o), o;
}
let We = null;
const Ed = () => We || rt;
let Ms, es;
{
  const e = Ws(), t = (n, s) => {
    let i;
    return (i = e[n]) || (i = e[n] = []), i.push(s), (o) => {
      i.length > 1 ? i.forEach((r) => r(o)) : i[0](o);
    };
  };
  Ms = t(
    "__VUE_INSTANCE_SETTERS__",
    (n) => We = n
  ), es = t(
    "__VUE_SSR_SETTERS__",
    (n) => ts = n
  );
}
const as = (e) => {
  const t = We;
  return Ms(e), e.scope.on(), () => {
    e.scope.off(), Ms(t);
  };
}, Wo = () => {
  We && We.scope.off(), Ms(null);
};
function gl(e) {
  return e.vnode.shapeFlag & 4;
}
let ts = !1;
function Od(e, t = !1, n = !1) {
  t && es(t);
  const { props: s, children: i } = e.vnode, o = gl(e);
  ad(e, s, o, t), dd(e, i, n || t);
  const r = o ? Cd(e, t) : void 0;
  return t && es(!1), r;
}
function Cd(e, t) {
  const n = e.type;
  e.accessCache = /* @__PURE__ */ Object.create(null), e.proxy = new Proxy(e.ctx, Ju);
  const { setup: s } = n;
  if (s) {
    Ct();
    const i = e.setupContext = s.length > 1 ? Id(e) : null, o = as(e), r = rs(
      s,
      e,
      0,
      [
        e.props,
        i
      ]
    ), a = da(r);
    if (Tt(), o(), (a || e.sp) && !Bn(e) && Wa(e), a) {
      if (r.then(Wo, Wo), t)
        return r.then((l) => {
          es(!0);
          try {
            Ho(e, l, t);
          } finally {
            es(!1);
          }
        }).catch((l) => {
          Gs(l, e, 0, void 0, !0), e.ssrRender = (d, u) => u("<!---->");
        });
      e.asyncDep = r;
    } else
      Ho(e, r);
  } else
    yl(e);
}
function Ho(e, t, n) {
  q(t) ? e.type.__ssrInlineRender ? e.ssrRender = t : e.render = t : pe(t) && (e.setupState = Ra(t)), yl(e);
}
function yl(e, t, n) {
  const s = e.type;
  e.render || (e.render = s.render || xt);
  {
    const i = as(e);
    Ct();
    try {
      Wu(e);
    } finally {
      Tt(), i();
    }
  }
}
const vl = /* @__PURE__ */ Symbol(), Td = {
  get(e, t) {
    return Ne(e, "get", ""), t === vl ? e : e[t];
  }
};
function Id(e) {
  const t = (n) => {
    e.exposed = n || {};
  };
  return {
    attrs: new Proxy(e.attrs, Td),
    slots: e.slots,
    emit: e.emit,
    expose: t
  };
}
function qs(e) {
  return e.exposed ? e.exposeProxy || (e.exposeProxy = new Proxy(Ra(pu(e.exposed)), {
    get(t, n) {
      if (n in t)
        return t[n];
      if (n in Kn)
        return Kn[n](e);
    },
    has(t, n) {
      return n in t || n in Kn;
    }
  })) : e.proxy;
}
function Ad(e) {
  return q(e) && "__vccOpts" in e;
}
const Pe = (e, t) => /* @__PURE__ */ vu(e, t, ts), Pd = "3.5.48";
/**
* @vue/runtime-dom v3.5.48
* (c) 2018-present Yuxi (Evan) You and Vue contributors
* @license MIT
**/
let Di;
const Go = typeof window < "u" && window.trustedTypes;
if (Go)
  try {
    Di = /* @__PURE__ */ Go.createPolicy("vue", {
      createHTML: (e) => e
    });
  } catch {
  }
const bl = Di ? (e) => Di.createHTML(e) : (e) => e, zd = "http://www.w3.org/2000/svg", Md = "http://www.w3.org/1998/Math/MathML", zt = typeof document < "u" ? document : null, Yo = zt && /* @__PURE__ */ zt.createElement("template"), jd = {
  insert: (e, t, n) => {
    t.insertBefore(e, n || null);
  },
  remove: (e) => {
    const t = e.parentNode;
    t && t.removeChild(e);
  },
  createElement: (e, t, n, s) => {
    const i = t === "svg" ? zt.createElementNS(zd, e) : t === "mathml" ? zt.createElementNS(Md, e) : n ? zt.createElement(e, { is: n }) : zt.createElement(e);
    return e === "select" && s && s.multiple != null && i.setAttribute("multiple", s.multiple), i;
  },
  createText: (e) => zt.createTextNode(e),
  createComment: (e) => zt.createComment(e),
  setText: (e, t) => {
    e.nodeValue = t;
  },
  setElementText: (e, t) => {
    e.textContent = t;
  },
  parentNode: (e) => e.parentNode,
  nextSibling: (e) => e.nextSibling,
  querySelector: (e) => zt.querySelector(e),
  setScopeId(e, t) {
    e.setAttribute(t, "");
  },
  // __UNSAFE__
  // Reason: innerHTML.
  // Static content here can only come from compiled templates.
  // As long as the user only uses trusted templates, this is safe.
  insertStaticContent(e, t, n, s, i, o) {
    const r = n ? n.previousSibling : t.lastChild;
    if (i && (i === o || i.nextSibling))
      for (; t.insertBefore(i.cloneNode(!0), n), !(i === o || !(i = i.nextSibling)); )
        ;
    else {
      Yo.innerHTML = bl(
        s === "svg" ? `<svg>${e}</svg>` : s === "mathml" ? `<math>${e}</math>` : e
      );
      const a = Yo.content;
      if (s === "svg" || s === "mathml") {
        const l = a.firstChild;
        for (; l.firstChild; )
          a.appendChild(l.firstChild);
        a.removeChild(l);
      }
      t.insertBefore(a, n);
    }
    return [
      // first
      r ? r.nextSibling : t.firstChild,
      // last
      n ? n.previousSibling : t.lastChild
    ];
  }
}, Rd = /* @__PURE__ */ Symbol("_vtc");
function Dd(e, t, n) {
  const s = e[Rd];
  s && (t = (t ? [t, ...s] : [...s]).join(" ")), t == null ? e.removeAttribute("class") : n ? e.setAttribute("class", t) : e.className = t;
}
const Xo = /* @__PURE__ */ Symbol("_vod"), Nd = /* @__PURE__ */ Symbol("_vsh"), Zd = /* @__PURE__ */ Symbol(""), Fd = /(?:^|;)\s*display\s*:/;
function Ld(e, t, n) {
  const s = e.style, i = xe(n);
  let o = !1;
  if (n && !i) {
    if (t)
      if (xe(t))
        for (const r of t.split(";")) {
          const a = r.slice(0, r.indexOf(":")).trim();
          n[a] == null && Mn(s, a, "");
        }
      else
        for (const r in t)
          n[r] == null && Mn(s, r, "");
    for (const r in n) {
      r === "display" && (o = !0);
      const a = n[r];
      a != null ? Bd(
        e,
        r,
        !xe(t) && t ? t[r] : void 0,
        a
      ) || Mn(s, r, a) : Mn(s, r, "");
    }
  } else if (i) {
    if (t !== n) {
      const r = s[Zd];
      r && (n += ";" + r), s.cssText = n, o = Fd.test(n);
    }
  } else t && e.removeAttribute("style");
  Xo in e && ((!i || t !== n) && (e[Xo] = o ? s.display : ""), e[Nd] && (s.display = "none"));
}
const hs = /\s*!important$/;
function Mn(e, t, n) {
  if (Y(n))
    n.forEach((s) => Mn(e, t, s));
  else if (n == null && (n = ""), t.startsWith("--"))
    hs.test(n) ? e.setProperty(t, n.replace(hs, ""), "important") : e.setProperty(t, n);
  else {
    const s = Ud(e, t);
    hs.test(n) ? e.setProperty(
      fn(s),
      n.replace(hs, ""),
      "important"
    ) : e[s] = n;
  }
}
const Qo = ["Webkit", "Moz", "ms"], pi = {};
function Ud(e, t) {
  const n = pi[t];
  if (n)
    return n;
  let s = ut(t);
  if (s !== "filter" && s in e)
    return pi[t] = s;
  s = pa(s);
  for (let i = 0; i < Qo.length; i++) {
    const o = Qo[i] + s;
    if (o in e)
      return pi[t] = o;
  }
  return t;
}
function Bd(e, t, n, s) {
  return e.tagName === "TEXTAREA" && (t === "width" || t === "height") && xe(s) && n === s;
}
const qo = "http://www.w3.org/1999/xlink";
function er(e, t, n, s, i, o = Vc(t)) {
  s && t.startsWith("xlink:") ? n == null ? e.removeAttributeNS(qo, t.slice(6, t.length)) : e.setAttributeNS(qo, t, n) : n == null || o && !_a(n) ? e.removeAttribute(t) : e.setAttribute(
    t,
    o ? "" : Ot(n) ? String(n) : n
  );
}
function tr(e, t, n, s, i) {
  if (t === "innerHTML" || t === "textContent") {
    n != null && (e[t] = t === "innerHTML" ? bl(n) : n);
    return;
  }
  const o = e.tagName;
  if (t === "value" && o !== "PROGRESS" && // custom elements may use _value internally
  !o.includes("-")) {
    const a = o === "OPTION" ? e.getAttribute("value") || "" : e.value, l = n == null ? (
      // #11647: value should be set as empty string for null and undefined,
      // but <input type="checkbox"> should be set as 'on'.
      e.type === "checkbox" ? "on" : ""
    ) : String(n);
    (a !== l || !("_value" in e)) && (e.value = l), n == null && e.removeAttribute(t), e._value = n;
    return;
  }
  let r = !1;
  if (n === "" || n == null) {
    const a = typeof e[t];
    a === "boolean" ? n = _a(n) : n == null && a === "string" ? (n = "", r = !0) : a === "number" && (n = 0, r = !0);
  }
  try {
    e[t] = n;
  } catch {
  }
  r && e.removeAttribute(i || t);
}
function sn(e, t, n, s) {
  e.addEventListener(t, n, s);
}
function Kd(e, t, n, s) {
  e.removeEventListener(t, n, s);
}
const nr = /* @__PURE__ */ Symbol("_vei");
function Vd(e, t, n, s, i = null) {
  const o = e[nr] || (e[nr] = {}), r = o[t];
  if (s && r)
    r.value = s;
  else {
    const [a, l] = Hd(t);
    if (s) {
      const d = o[t] = Xd(
        s,
        i
      );
      sn(e, a, d, l);
    } else r && (Kd(e, a, r, l), o[t] = void 0);
  }
}
const Jd = /(Once|Passive|Capture)$/, Wd = /^on:?(?:Once|Passive|Capture)$/;
function Hd(e) {
  let t, n;
  for (; (n = e.match(Jd)) && !Wd.test(e); )
    t || (t = {}), e = e.slice(0, e.length - n[1].length), t[n[1].toLowerCase()] = !0;
  return [e[2] === ":" ? e.slice(3) : fn(e.slice(2)), t];
}
let mi = 0;
const Gd = /* @__PURE__ */ Promise.resolve(), Yd = () => mi || (Gd.then(() => mi = 0), mi = Date.now());
function Xd(e, t) {
  const n = (s) => {
    if (!s._vts)
      s._vts = Date.now();
    else if (s._vts <= n.attached)
      return;
    const i = n.value;
    if (Y(i)) {
      const o = s.stopImmediatePropagation;
      s.stopImmediatePropagation = () => {
        o.call(s), s._stopped = !0;
      };
      const r = i.slice(), a = [s];
      for (let l = 0; l < r.length && !s._stopped; l++) {
        const d = r[l];
        d && ht(
          d,
          t,
          5,
          a
        );
      }
    } else
      ht(
        i,
        t,
        5,
        [s]
      );
  };
  return n.value = e, n.attached = Yd(), n;
}
const sr = (e) => e.charCodeAt(0) === 111 && e.charCodeAt(1) === 110 && // lowercase letter
e.charCodeAt(2) > 96 && e.charCodeAt(2) < 123, Qd = (e, t, n, s, i, o) => {
  const r = i === "svg";
  t === "class" ? Dd(e, s, r) : t === "style" ? Ld(e, n, s) : Ks(t) ? Vs(t) || Vd(e, t, n, s, o) : (t[0] === "." ? (t = t.slice(1), !0) : t[0] === "^" ? (t = t.slice(1), !1) : qd(e, t, s, r)) ? (tr(e, t, s), !e.tagName.includes("-") && (t === "value" || t === "checked" || t === "selected") && er(e, t, s, r, o, t !== "value")) : /* #11081 force set props for possible async custom element */ e._isVueCE && // #12408 check if it's declared prop or it's async custom element
  (ef(e, t) || // @ts-expect-error _def is private
  e._def.__asyncLoader && (/[A-Z]/.test(t) || !xe(s))) ? tr(e, ut(t), s, o, t) : (t === "true-value" ? e._trueValue = s : t === "false-value" && (e._falseValue = s), er(e, t, s, r));
};
function qd(e, t, n, s) {
  if (s)
    return !!(t === "innerHTML" || t === "textContent" || t in e && sr(t) && q(n));
  if (t === "spellcheck" || t === "draggable" || t === "translate" || t === "autocorrect" || t === "sandbox" && e.tagName === "IFRAME" || t === "form" || t === "list" && e.tagName === "INPUT" || t === "type" && e.tagName === "TEXTAREA")
    return !1;
  if (t === "width" || t === "height") {
    const i = e.tagName;
    if (i === "IMG" || i === "VIDEO" || i === "CANVAS" || i === "SOURCE")
      return !1;
  }
  return sr(t) && xe(n) ? !1 : t in e;
}
function ef(e, t) {
  const n = (
    // @ts-expect-error _def is private
    e._def.props
  );
  if (!n)
    return !1;
  const s = ut(t);
  return Array.isArray(n) ? n.some((i) => ut(i) === s) : Object.keys(n).some((i) => ut(i) === s);
}
const js = (e) => {
  const t = e.props["onUpdate:modelValue"] || !1;
  return Y(t) ? (n) => $s(t, n) : t;
};
function tf(e) {
  e.target.composing = !0;
}
function ir(e) {
  const t = e.target;
  t.composing && (t.composing = !1, t.dispatchEvent(new Event("input")));
}
const rn = /* @__PURE__ */ Symbol("_assign"), ps = /* @__PURE__ */ Symbol("_initialValue");
function _i(e, t, n) {
  return t && (e = e.trim()), n && (e = is(e)), e;
}
const ot = {
  created(e, { modifiers: { lazy: t, trim: n, number: s } }, i) {
    e.parentNode && (e.type === "text" ? e[ps] = e.defaultValue.replace(/[\r\n]/g, "") : e.type === "textarea" && (e[ps] = e.defaultValue.replace(/\r\n?/g, `
`))), e[rn] = js(i);
    const o = s || i.props && i.props.type === "number";
    sn(e, t ? "change" : "input", (r) => {
      r.target.composing || e[rn](_i(e.value, n, o));
    }), (n || o) && sn(e, "change", () => {
      e.value = _i(e.value, n, o);
    }), t || (sn(e, "compositionstart", tf), sn(e, "compositionend", ir), sn(e, "change", ir));
  },
  // set value on mounted so it's after min/max for type="range"
  mounted(e, { value: t, modifiers: { trim: n, number: s } }) {
    const i = t ?? "", o = e[ps];
    delete e[ps], o !== void 0 && (e.type === "text" || e.type === "textarea") && e.value !== o ? e[rn](_i(e.value, n, s)) : e.value = i;
  },
  beforeUpdate(e, { value: t, oldValue: n, modifiers: { lazy: s, trim: i, number: o } }, r) {
    if (e[rn] = js(r), e.composing) return;
    const a = (o || e.type === "number") && !/^0\d/.test(e.value) ? is(e.value) : e.value, l = t ?? "";
    if (a === l)
      return;
    const d = e.getRootNode();
    (d instanceof Document || d instanceof ShadowRoot) && d.activeElement === e && e.type !== "range" && (s && t === n || i && e.value.trim() === l) || (e.value = l);
  }
}, nf = {
  // <select multiple> value need to be deep traversed
  deep: !0,
  created(e, { value: t, modifiers: { number: n } }, s) {
    e._modelValue = t, sn(e, "change", () => {
      const i = Array.prototype.filter.call(e.options, (l) => l.selected).map(
        (l) => n ? is(Rs(l)) : Rs(l)
      ), o = e.multiple, r = o ? un(e._modelValue) ? new Set(i) : i : i[0], a = e._pendingValue = [
        o,
        o ? Y(r) ? i.slice() : i : r
      ];
      try {
        e[rn](r);
      } finally {
        Na(() => {
          e._pendingValue === a && (e._pendingValue = void 0);
        });
      }
    }), e[rn] = js(s);
  },
  // set value in mounted & updated because <select> relies on its children
  // <option>s.
  mounted(e, { value: t, modifiers: { number: n } }) {
    or(e, t, n);
  },
  beforeUpdate(e, { value: t }, n) {
    e._modelValue = t, e[rn] = js(n);
  },
  updated(e, { value: t, modifiers: { number: n } }) {
    const s = e._pendingValue;
    e._pendingValue = void 0, (!s || s[0] !== e.multiple || !sf(t, s[1], s[0])) && or(e, t, n);
  }
};
function sf(e, t, n) {
  if (!n || Y(e)) return Jt(e, t);
  if (un(e)) {
    if (e.size !== t.length) return !1;
    for (const s of t)
      if (!e.has(s)) return !1;
    return !0;
  }
  return !1;
}
function or(e, t, n = !1) {
  const s = e.multiple, i = Y(t);
  if (!(s && !i && !un(t))) {
    for (let o = 0, r = e.options.length; o < r; o++) {
      const a = e.options[o], l = Rs(a);
      if (s)
        if (i) {
          const d = typeof l;
          d === "string" || d === "number" ? a.selected = t.some((u) => String(u) === String(l)) : a.selected = Hc(t, l) > -1;
        } else
          a.selected = t.has(l) || n && typeof l == "string" && t.has(is(l));
      else if (Jt(Rs(a), t)) {
        e.selectedIndex !== o && (e.selectedIndex = o);
        return;
      }
    }
    !s && e.selectedIndex !== -1 && (e.selectedIndex = -1);
  }
}
function Rs(e) {
  return "_value" in e ? e._value : e.value;
}
const of = ["ctrl", "shift", "alt", "meta"], rf = {
  stop: (e) => e.stopPropagation(),
  prevent: (e) => e.preventDefault(),
  self: (e) => e.target !== e.currentTarget,
  ctrl: (e) => !e.ctrlKey,
  shift: (e) => !e.shiftKey,
  alt: (e) => !e.altKey,
  meta: (e) => !e.metaKey,
  left: (e) => "button" in e && e.button !== 0,
  middle: (e) => "button" in e && e.button !== 1,
  right: (e) => "button" in e && e.button !== 2,
  exact: (e, t) => of.some((n) => e[`${n}Key`] && !t.includes(n))
}, wl = (e, t) => {
  if (!e) return e;
  const n = e._withMods || (e._withMods = {}), s = t.join(".");
  return n[s] || (n[s] = (i, ...o) => {
    for (let r = 0; r < t.length; r++) {
      const a = rf[t[r]];
      if (a && a(i, t)) return;
    }
    return e(i, ...o);
  });
}, af = /* @__PURE__ */ je({ patchProp: Qd }, jd);
let rr;
function lf() {
  return rr || (rr = hd(af));
}
const cf = (...e) => {
  const t = lf().createApp(...e), { mount: n } = t;
  return t.mount = (s) => {
    const i = df(s);
    if (!i) return;
    const o = t._component;
    !q(o) && !o.render && !o.template && (o.template = i.innerHTML), i.nodeType === 1 && (i.textContent = "");
    const r = n(i, !1, uf(i));
    return i instanceof Element && (i.removeAttribute("v-cloak"), i.setAttribute("data-v-app", "")), r;
  }, t;
};
function uf(e) {
  if (e instanceof SVGElement)
    return "svg";
  if (typeof MathMLElement == "function" && e instanceof MathMLElement)
    return "mathml";
}
function df(e) {
  return xe(e) ? document.querySelector(e) : e;
}
function ff(e) {
  const t = e.trim().replace(/\/+$/, "");
  return t ? /\/chat\/completions$/i.test(t) ? t : /\/v\d+$/i.test(t) ? `${t}/chat/completions` : `${t}/v1/chat/completions` : "";
}
function hf(e) {
  const t = e ?? {}, n = Number(t.prompt_tokens ?? t.input_tokens ?? 0) || 0, s = Number(t.completion_tokens ?? t.output_tokens ?? 0) || 0, i = t.prompt_tokens_details ?? {}, o = Number(
    i.cached_tokens ?? t.prompt_cache_hit_tokens ?? t.cache_read_input_tokens ?? t.cached_tokens ?? 0
  ) || 0;
  return {
    prompt: Math.max(0, Math.round(n)),
    completion: Math.max(0, Math.round(s)),
    cached: Math.max(0, Math.round(o))
  };
}
function Ni(e) {
  const t = String(e ?? "").trim(), n = t.match(/```(?:json)?\s*([\s\S]*?)```/i), s = (n ? n[1] : t).trim();
  try {
    const r = JSON.parse(s);
    if (r && typeof r == "object" && !Array.isArray(r))
      return r;
  } catch {
  }
  const i = s.indexOf("{"), o = s.lastIndexOf("}");
  if (i >= 0 && o > i) {
    const r = JSON.parse(s.slice(i, o + 1));
    if (r && typeof r == "object" && !Array.isArray(r))
      return r;
  }
  throw new Error("模型输出无法解析为 JSON 对象");
}
function jn(e, t = fetch) {
  return async (n) => {
    var l, d, u, c;
    const s = ff(e.baseUrl);
    if (!s || !e.model.trim())
      throw new Error("接口地址或模型名为空");
    const i = new AbortController(), o = e.timeoutMs ?? 12e4, r = setTimeout(() => i.abort(new Error("请求超时")), o), a = () => {
      var h;
      return i.abort((h = n.signal) == null ? void 0 : h.reason);
    };
    n.signal && (n.signal.aborted ? i.abort(n.signal.reason) : n.signal.addEventListener("abort", a, { once: !0 }));
    try {
      const h = {
        model: e.model.trim(),
        messages: n.messages,
        temperature: n.temperature ?? e.temperature ?? 0.3,
        max_tokens: n.maxTokens ?? e.maxTokens ?? 4096
      };
      (l = n.tools) != null && l.length && (h.tools = n.tools, h.tool_choice = n.tool_choice ?? "auto");
      const y = await t(s, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...e.apiKey.trim() ? { Authorization: `Bearer ${e.apiKey.trim()}` } : {}
        },
        body: JSON.stringify(h),
        signal: i.signal
      });
      if (!y.ok) {
        const m = await y.text().catch(() => "");
        throw new Error(`HTTP ${y.status}: ${m.slice(0, 240)}`);
      }
      const v = await y.json(), _ = (u = (d = v.choices) == null ? void 0 : d[0]) == null ? void 0 : u.message;
      return {
        content: typeof (_ == null ? void 0 : _.content) == "string" ? _.content : "",
        tool_calls: Array.isArray(_ == null ? void 0 : _.tool_calls) ? _.tool_calls : [],
        usage: hf(v.usage),
        raw: v
      };
    } finally {
      clearTimeout(r), (c = n.signal) == null || c.removeEventListener("abort", a);
    }
  };
}
const ar = 30;
function vn(e, t) {
  const n = new Map(e.map((o) => [o.rev_id, o])), s = /* @__PURE__ */ new Set();
  let i = t;
  for (; i && !s.has(i); ) {
    const o = n.get(i);
    if (!o) break;
    s.add(i), i = o.parent_rev_id;
  }
  return s;
}
function pf(e, t, n) {
  const s = new Map(e.map((r) => [r.rev_id, r])), i = /* @__PURE__ */ new Set();
  let o = t;
  for (; o && !i.has(o); ) {
    i.add(o);
    const r = s.get(o);
    if (!r) break;
    if (r.floor <= n) return r;
    o = r.parent_rev_id;
  }
  return null;
}
function mf(e, t, n, s) {
  const i = new Map(e.map((h) => [h.rev_id, h])), o = [], r = /* @__PURE__ */ new Set();
  let a = t;
  for (; a && !r.has(a); ) {
    r.add(a);
    const h = i.get(a);
    if (!h) break;
    o.push(h), a = h.parent_rev_id;
  }
  const l = o.findIndex((h) => h.floor === n);
  if (l < 0) return { target: o[0] ?? null, invalidated: !1 };
  const d = o[l];
  if (d.floor_content_hash === s)
    return { target: o[0] ?? null, invalidated: !1 };
  const u = d.parent_rev_id;
  return { target: u ? i.get(u) ?? null : null, invalidated: !0 };
}
function Zi(e) {
  const t = Object.values(e).filter((s) => typeof s == "number");
  return Object.entries(e).filter(([s, i]) => t.indexOf(+s) === -1).map(([s, i]) => i);
}
function lr(e, t = "|") {
  return e.map((n) => Ol(n)).join(t);
}
function Fi(e, t) {
  return typeof t == "bigint" ? t.toString() : t;
}
class _f {
  constructor(t) {
    this._getter = t, this._value = void 0;
  }
  get value() {
    const t = this._getter;
    return t !== void 0 && (this._value = t(), this._getter = void 0), this._value;
  }
}
function uo(e) {
  return new _f(e);
}
function gf(e) {
  return e == null;
}
function fo(e) {
  const t = e.startsWith("^") ? 1 : 0, n = e.endsWith("$") ? e.length - 1 : e.length;
  return e.slice(t, n);
}
function yf(e, t) {
  const n = e / t, s = Math.round(n), i = 4 * Number.EPSILON * Math.max(Math.abs(n), 1);
  return Math.abs(n - s) < i ? 0 : n - s;
}
function hn(e, t, n) {
  Object.defineProperty(e, t, {
    value: n,
    writable: !0,
    enumerable: !0,
    configurable: !0
  });
}
function $l(e) {
  const t = Object.getOwnPropertyDescriptor(e, "shape");
  return t != null && t.get ? t.get.raw : t == null ? void 0 : t.value;
}
function Nt(e) {
  return $l(e._zod.def) ?? e._zod.def.shape;
}
function kl(e, t, n) {
  Object.defineProperty(e, t, {
    get() {
      const s = n();
      return hn(this, t, s), s;
    },
    enumerable: !0,
    configurable: !0
  });
}
function Sl(e, t, n) {
  t in e ? hn(e, t, n) : e[t] = n;
}
function dn(e, t, n, s) {
  const i = Nt(t);
  for (const o of n) {
    const r = Object.getOwnPropertyDescriptor(i, o);
    r.enumerable && (r.get ? kl(e, o, () => {
      const a = t._zod.def.shape[o];
      return s ? s(a, o) : a;
    }) : Sl(e, o, s ? s(r.value, o) : r.value));
  }
}
function vf(e, t) {
  for (const n of Reflect.ownKeys(t)) {
    const s = Object.getOwnPropertyDescriptor(t, n);
    s.enumerable && (s.get ? kl(e, n, () => t[n]) : Sl(e, n, s.value));
  }
}
function qe(...e) {
  const t = {};
  for (const n of e) {
    const s = Object.getOwnPropertyDescriptors(n);
    Object.assign(t, s);
  }
  return Object.defineProperties({}, t);
}
function bf(e) {
  return JSON.stringify(e);
}
function wf(e) {
  return e.toLowerCase().trim().replace(/[^\w\s-]/g, "").replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "");
}
const xl = "captureStackTrace" in Error ? Error.captureStackTrace : (...e) => {
};
function Ds(e) {
  return typeof e == "object" && e !== null && !Array.isArray(e);
}
const $f = /* @__PURE__ */ uo(() => {
  var e;
  if (It.jitless || typeof navigator < "u" && ((e = navigator == null ? void 0 : navigator.userAgent) != null && e.includes("Cloudflare")))
    return !1;
  try {
    const t = Function;
    return new t(""), !0;
  } catch {
    return !1;
  }
});
function ns(e) {
  if (Ds(e) === !1)
    return !1;
  const t = e.constructor;
  if (t === void 0 || typeof t != "function")
    return !0;
  const n = t.prototype;
  return !(Ds(n) === !1 || Object.prototype.hasOwnProperty.call(n, "isPrototypeOf") === !1);
}
function El(e) {
  return ns(e) ? { ...e } : Array.isArray(e) ? [...e] : e instanceof Map ? new Map(e) : e instanceof Set ? new Set(e) : e;
}
const kf = /* @__PURE__ */ new Set(["string", "number", "symbol"]);
function ei(e) {
  return e.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function Yt(e, t, n) {
  const s = new e._zod.constr(t ?? e._zod.def);
  return (!t || n != null && n.parent) && (s._zod.parent = e), s;
}
function G(e) {
  const t = e;
  if (!t)
    return {};
  if (typeof t == "string")
    return { error: () => t };
  if ((t == null ? void 0 : t.message) !== void 0) {
    if ((t == null ? void 0 : t.error) !== void 0)
      throw new Error("Cannot specify both `message` and `error` params");
    t.error = t.message;
  }
  return delete t.message, typeof t.error == "string" ? { ...t, error: () => t.error } : t;
}
function Ol(e) {
  return typeof e == "bigint" ? e.toString() + "n" : typeof e == "string" ? `"${e}"` : `${e}`;
}
function Sf(e) {
  return Object.keys(e).filter((t) => e[t]._zod.optin !== void 0 && e[t]._zod.optout === "optional");
}
const Cl = {
  safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
  float32: [-34028234663852886e22, 34028234663852886e22],
  float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
}, xf = {
  int64: [/* @__PURE__ */ BigInt("-9223372036854775808"), /* @__PURE__ */ BigInt("9223372036854775807")],
  uint64: [/* @__PURE__ */ BigInt(0), /* @__PURE__ */ BigInt("18446744073709551615")]
};
function Ef(e, t) {
  const n = e._zod.def, s = n.checks;
  if (s && s.length > 0)
    throw new Error(".pick() cannot be used on object schemas containing refinements");
  const o = {};
  return dn(o, e, ti(e, t)), Yt(e, qe(n, { shape: o, checks: [] }));
}
function ti(e, t) {
  var i;
  const n = Nt(e), s = [];
  for (const o of Reflect.ownKeys(t)) {
    if (!((i = Object.getOwnPropertyDescriptor(n, o)) != null && i.enumerable))
      throw new Error(`Unrecognized key: "${String(o)}"`);
    t[o] && s.push(o);
  }
  return s;
}
function Of(e, t) {
  const n = e._zod.def, s = n.checks;
  if (s && s.length > 0)
    throw new Error(".omit() cannot be used on object schemas containing refinements");
  const o = new Set(ti(e, t)), r = {};
  return dn(r, e, Reflect.ownKeys(Nt(e)).filter((a) => !o.has(a))), Yt(e, qe(n, { shape: r, checks: [] }));
}
function Cf(e, t) {
  if (!ns(t))
    throw new Error("Invalid input to extend: expected a plain object");
  const n = e._zod.def.checks;
  if (n && n.length > 0) {
    const i = Nt(e);
    for (const o of Reflect.ownKeys(t))
      if (Object.getOwnPropertyDescriptor(i, o) !== void 0)
        throw new Error("Cannot overwrite keys on object schemas containing refinements. Use `.safeExtend()` instead.");
  }
  return Yt(e, qe(e._zod.def, { shape: Tl(e, t) }));
}
function Tl(e, t) {
  const n = {};
  return dn(n, e, Reflect.ownKeys(Nt(e))), vf(n, t), n;
}
function Tf(e, t) {
  if (!ns(t))
    throw new Error("Invalid input to safeExtend: expected a plain object");
  return Yt(e, qe(e._zod.def, { shape: Tl(e, t) }));
}
function If(e, t) {
  var i, o;
  if (!((i = t == null ? void 0 : t._zod) != null && i.def))
    throw new Error("Invalid input to merge: expected an object schema. To merge a plain shape, use `.extend()`.");
  if ((o = e._zod.def.checks) != null && o.length)
    throw new Error(".merge() cannot be used on object schemas containing refinements. Use .safeExtend() instead.");
  const n = {};
  dn(n, e, Reflect.ownKeys(Nt(e))), dn(n, t, Reflect.ownKeys(Nt(t)));
  const s = qe(e._zod.def, {
    shape: n,
    get catchall() {
      return t._zod.def.catchall;
    },
    checks: t._zod.def.checks ?? []
  });
  return Yt(e, s);
}
function cr(e, t, n, s = "partial") {
  const o = t._zod.def.checks;
  if (o && o.length > 0)
    throw new Error(`.${s}() cannot be used on object schemas containing refinements`);
  const a = n ? new Set(ti(t, n)) : void 0, l = {};
  return dn(l, t, Reflect.ownKeys(Nt(t)), e && ((d, u) => a && !a.has(u) ? d : new e({ type: "optional", innerType: d }))), Yt(t, qe(t._zod.def, { shape: l, checks: [] }));
}
function Af(e, t, n) {
  const s = n ? new Set(ti(t, n)) : void 0, i = {};
  return dn(i, t, Reflect.ownKeys(Nt(t)), (o, r) => (
    // overwrite with non-optional
    s && !s.has(r) ? o : new e({ type: "nonoptional", innerType: o })
  )), Yt(t, qe(t._zod.def, { shape: i }));
}
function Rt(e, t = 0) {
  var n;
  if (e.aborted === !0)
    return !0;
  for (let s = t; s < e.issues.length; s++)
    if (((n = e.issues[s]) == null ? void 0 : n.continue) !== !0)
      return !0;
  return !1;
}
function Pf(e, t = 0) {
  var n;
  if (e.aborted === !0)
    return !0;
  for (let s = t; s < e.issues.length; s++)
    if (((n = e.issues[s]) == null ? void 0 : n.continue) === !1)
      return !0;
  return !1;
}
function Il(e, t) {
  return t.map((n) => {
    var s;
    return (s = n).path ?? (s.path = []), n.path.unshift(e), n;
  });
}
function Pn(e) {
  return typeof e == "string" ? e : e == null ? void 0 : e.message;
}
function ur(e) {
  const t = [];
  for (const n of e ?? []) {
    const s = n._zod.def;
    if (!/_(length|size)$|_equals$/.test(s.check))
      break;
    const i = s.maximum ?? s.length ?? s.size;
    i >= 0 && t.push([i, n]);
  }
  return t;
}
function Li(e, t, n) {
  var s;
  for (let i = t; i < e.length; i++)
    (s = e[i]).schema ?? (s.schema = n);
}
function On(e, t, n) {
  var l, d, u, c, h, y, v, _, m, p;
  var s;
  const i = (d = (l = e.inst) == null ? void 0 : l._zod) == null ? void 0 : d.traits;
  i != null && i.has("$ZodType") && (i.has("$ZodCheck") ? (s = e).schema ?? (s.schema = e.inst) : e.schema = e.inst);
  const o = e.schema !== e.inst ? (c = (u = e.schema) == null ? void 0 : u._zod.def) == null ? void 0 : c.error : void 0, r = e.message ? e.message : Pn((v = (y = (h = e.inst) == null ? void 0 : h._zod.def) == null ? void 0 : y.error) == null ? void 0 : v.call(y, e)) ?? Pn(o == null ? void 0 : o(e)) ?? Pn((_ = t == null ? void 0 : t.error) == null ? void 0 : _.call(t, e)) ?? Pn((m = n.customError) == null ? void 0 : m.call(n, e)) ?? Pn((p = n.localeError) == null ? void 0 : p.call(n, e)) ?? "Invalid input", a = {};
  for (const f of Object.keys(e))
    f === "inst" || f === "schema" || f === "continue" || f === "input" || f === "__proto__" || (a[f] = e[f]);
  return a.path ?? (a.path = []), a.message = r, t != null && t.reportInput && (a.input = e.input), a;
}
const zf = /[\uD800-\uDBFF]/;
function ho(e) {
  const t = e.length;
  if (!zf.test(e))
    return t;
  let n = t;
  for (let s = 0; s < t - 1; s++)
    (e.charCodeAt(s) & 64512) === 55296 && (e.charCodeAt(s + 1) & 64512) === 56320 && (n--, s++);
  return n;
}
function po(e) {
  return Array.isArray(e) ? "array" : typeof e == "string" ? "string" : "unknown";
}
function Mf(e) {
  const t = typeof e;
  switch (t) {
    case "number":
      return Number.isNaN(e) ? "nan" : "number";
    case "object": {
      if (e === null)
        return "null";
      if (Array.isArray(e))
        return "array";
      const n = e;
      if (n && Object.getPrototypeOf(n) !== Object.prototype && "constructor" in n && n.constructor)
        return n.constructor.name;
    }
  }
  return t;
}
function ss(...e) {
  const [t, n, s] = e;
  return typeof t == "string" ? {
    message: t,
    code: "custom",
    input: n,
    inst: s
  } : { ...t };
}
function jf(e, t) {
  for (const n in t) {
    const s = Object.getOwnPropertyDescriptor(t, n);
    s.get ? Object.defineProperty(e, n, { ...s, enumerable: !1 }) : Rf(e, n, s.value);
  }
}
function Ht(e, t, n, s = !0) {
  return Object.defineProperty(e, t, { configurable: !0, writable: !0, enumerable: s, value: n }), n;
}
function Al(e, t, n) {
  return Ht(e, t, n, !1);
}
function Pl(e, t) {
  for (const n in e) {
    const s = e[n];
    Object.defineProperty(t, n, {
      configurable: !0,
      enumerable: !0,
      get() {
        return Ht(this, n, s(this));
      },
      set(i) {
        Ht(this, n, i);
      }
    });
  }
  return t;
}
function Rf(e, t, n) {
  Object.defineProperty(e, t, {
    configurable: !0,
    get() {
      return this == null ? n : Ht(this, t, n.bind(this));
    },
    set(s) {
      Ht(this, t, s);
    }
  });
}
function Df(e, t) {
  const n = Object.getPrototypeOf(e);
  return t in n ? void 0 : n;
}
let gi, Lt = !1;
const Nf = {
  configurable: !0,
  get() {
    Lt = !0;
  }
};
function fe(e, t, n) {
  const s = Object.getPrototypeOf(e._zod);
  if (t in s && gi !== e._zod) {
    gi = void 0;
    return;
  }
  gi = e._zod, Object.defineProperty(s, t, {
    configurable: !0,
    get() {
      Object.defineProperty(this, t, Nf);
      const i = Lt;
      Lt = !1;
      try {
        const o = n(this);
        return Lt ? delete this[t] : Object.defineProperty(this, t, { configurable: !0, writable: !0, value: o }), Lt = Lt || i, o;
      } catch (o) {
        throw delete this[t], Lt = Lt || i, o;
      }
    },
    set(i) {
      Object.defineProperty(this, t, { configurable: !0, writable: !0, value: i });
    }
  });
}
function Zf(e, t, n, s) {
  const i = Df(e, t);
  i && Object.defineProperty(i, t, {
    configurable: !0,
    get() {
      const o = { configurable: !0, writable: !0, enumerable: s, value: void 0 };
      return Object.defineProperty(this, t, o), o.value = n(this), Object.defineProperty(this, t, o), o.value;
    },
    set(o) {
      Object.defineProperty(this, t, { configurable: !0, writable: !0, enumerable: s, value: o });
    }
  });
}
const Ff = "~constantCatch";
function Lf(e) {
  const t = () => e;
  return t[Ff] = !0, t;
}
var dr;
const yi = { value: void 0, enumerable: !1 };
let fr = "captureStackTrace" in Error ? Error : null;
function Uf(e) {
  const t = fr;
  if (t) {
    const n = t.stackTraceLimit;
    if (typeof n == "number") {
      try {
        t.stackTraceLimit = 0;
      } catch {
        return fr = null, new e();
      }
      try {
        return new e();
      } finally {
        t.stackTraceLimit = n;
      }
    }
  }
  return new e();
}
function I(e, t, n, s) {
  const i = {};
  function o(h) {
    this.def = h, this.constr = c, this.traits = /* @__PURE__ */ new Set();
  }
  o.prototype = i;
  const r = n, a = r && /* @__PURE__ */ new WeakSet();
  function l(h, y) {
    if (h._zod) {
      if (h._zod.traits.has(e))
        return;
    } else {
      yi.value = new o(y);
      try {
        Object.defineProperty(h, "_zod", yi);
      } finally {
        yi.value = void 0;
      }
    }
    if (h._zod.traits.add(e), t(h, y), a) {
      const _ = Object.getPrototypeOf(h), m = h._zod.constr.prototype;
      let p = _;
      for (; p && p !== m; )
        p = Object.getPrototypeOf(p);
      const f = p ?? _;
      a.has(f) || (a.add(f), jf(f, r));
    }
    const v = c.prototype;
    for (const _ in v)
      Object.prototype.hasOwnProperty.call(v, _) && (_ in h || (h[_] = v[_].bind(h)));
  }
  const d = (s == null ? void 0 : s.Parent) ?? Object;
  class u extends d {
  }
  Object.defineProperty(u, "name", { value: e });
  function c(h) {
    var m;
    const y = s != null && s.Parent ? Uf(u) : this;
    l(y, h);
    const v = y._zod.deferred;
    if (v) {
      for (const p of v)
        p();
      y._zod.deferred = void 0;
    }
    const _ = (m = globalThis.__zod_globalConfig) == null ? void 0 : m.postProcessor;
    return _ && _(y), y;
  }
  return Object.defineProperty(c, "init", { value: l }), Object.defineProperty(c, Symbol.hasInstance, {
    value: (h) => {
      var y, v;
      return s != null && s.Parent && h instanceof s.Parent ? !0 : (v = (y = h == null ? void 0 : h._zod) == null ? void 0 : y.traits) == null ? void 0 : v.has(e);
    }
  }), Object.defineProperty(c, "name", { value: e }), c;
}
class cn extends Error {
  constructor() {
    super("Encountered Promise during synchronous parse. Use .parseAsync() instead.");
  }
}
class zl extends Error {
  constructor(t) {
    super(`Encountered unidirectional transform during encode: ${t}`), this.name = "ZodEncodeError";
  }
}
(dr = globalThis).__zod_globalConfig ?? (dr.__zod_globalConfig = {});
const It = globalThis.__zod_globalConfig;
function Xt(e) {
  return e && Object.assign(It, e), It;
}
function Bf() {
  const e = this._zod;
  return e.message ?? (e.message = JSON.stringify(e.def, Fi, 2)), e.message;
}
function Kf(e) {
  this._zod.message = e;
}
const Vf = {
  get: Bf,
  set: Kf,
  enumerable: !0,
  configurable: !0
}, vi = { value: void 0, enumerable: !1 }, hr = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]), Jf = (e, t) => {
  e.name = "$ZodError", vi.value = t, Object.defineProperty(e, "issues", vi), vi.value = void 0, Object.defineProperty(e, "message", Vf);
  const n = Object.getPrototypeOf(e);
  hr.has(n) || (hr.add(n), Object.defineProperty(n, "toString", {
    configurable: !0,
    enumerable: !1,
    get() {
      const s = () => this.message;
      return Object.defineProperty(this, "toString", { value: s, configurable: !0, writable: !0 }), s;
    },
    set(s) {
      Object.defineProperty(this, "toString", { value: s, configurable: !0, writable: !0 });
    }
  }));
}, Wf = I("$ZodError", Jf);
function Hf(e, t, n) {
  return Object.prototype.hasOwnProperty.call(e, t) || (t === "__proto__" ? Object.defineProperty(e, t, { value: n(), writable: !0, enumerable: !0, configurable: !0 }) : e[t] = n()), e[t];
}
function Gf(e, t = (n) => n.message) {
  const n = {}, s = [];
  for (const i of e.issues)
    i.path.length > 0 ? Hf(n, i.path[0], () => []).push(t(i)) : s.push(t(i));
  return { formErrors: s, fieldErrors: n };
}
function Yf(e, t = (n) => n.message) {
  const n = { _errors: [] }, s = (i, o = []) => {
    for (const r of i.issues)
      if (r.code === "invalid_union" && r.errors.length)
        r.errors.map((a) => s({ issues: a }, [...o, ...r.path]));
      else if (r.code === "invalid_key")
        s({ issues: r.issues }, [...o, ...r.path]);
      else if (r.code === "invalid_element")
        s({ issues: r.issues }, [...o, ...r.path]);
      else {
        const a = [...o, ...r.path];
        if (a.length === 0)
          n._errors.push(t(r));
        else {
          let l = n, d = 0;
          for (; d < a.length; ) {
            const u = a[d], c = d === a.length - 1;
            if (u === "_errors") {
              c && l._errors.push(t(r)), d++;
              continue;
            }
            Object.prototype.hasOwnProperty.call(l, u) || Object.defineProperty(l, u, {
              value: { _errors: [] },
              enumerable: !0,
              writable: !0,
              configurable: !0
            });
            const h = l[u];
            c && h._errors.push(t(r)), l = h, d++;
          }
        }
      }
  };
  return s(e), n;
}
function ni(e, t) {
  return { callee: (t == null ? void 0 : t.callee) ?? e, Err: t == null ? void 0 : t.Err };
}
const mo = (e) => {
  const t = (n, s, i, o) => {
    const r = i ? { ...i, async: !1 } : { async: !1 }, a = n._zod.run({ value: s, issues: [] }, r);
    if (a instanceof Promise)
      throw new cn();
    if (a.issues.length) {
      const l = new ((o == null ? void 0 : o.Err) ?? e)(a.issues.map((d) => On(d, r, Xt())));
      throw xl(l, (o == null ? void 0 : o.callee) ?? t), l;
    }
    return a.value;
  };
  return t;
}, _o = (e) => {
  const t = async (n, s, i, o) => {
    const r = i ? { ...i, async: !0 } : { async: !0 };
    let a = n._zod.run({ value: s, issues: [] }, r);
    if (a instanceof Promise && (a = await a), a.issues.length) {
      const l = new ((o == null ? void 0 : o.Err) ?? e)(a.issues.map((d) => On(d, r, Xt())));
      throw xl(l, (o == null ? void 0 : o.callee) ?? t), l;
    }
    return a.value;
  };
  return t;
}, go = (e) => (t, n, s) => {
  const i = s ? { ...s, async: !1 } : { async: !1 }, o = t._zod.run({ value: n, issues: [] }, i);
  if (o instanceof Promise)
    throw new cn();
  return o.issues.length ? Ml(e, o.issues, i) : { success: !0, data: o.value };
};
function Ml(e, t, n) {
  let s;
  return {
    success: !1,
    get error() {
      return s || (s = new e(t.map((i) => On(i, n, Xt()))), t = void 0, n = void 0), s;
    },
    set error(i) {
      s = i, t = void 0, n = void 0;
    }
  };
}
const yo = (e) => async (t, n, s) => {
  const i = s ? { ...s, async: !0 } : { async: !0 };
  let o = t._zod.run({ value: n, issues: [] }, i);
  return o instanceof Promise && (o = await o), o.issues.length ? Ml(e, o.issues, i) : { success: !0, data: o.value };
}, Xf = /* @__PURE__ */ Symbol.for("zod.compile.invalid"), Qf = /* @__PURE__ */ Symbol.for("zod.compile.fallback"), qf = (e, t, n) => {
  const s = e._zod.bag.validator;
  if (s !== void 0) {
    if (s(t) !== Xf)
      return !0;
    if (s.definite === !0 && n === void 0)
      return !1;
  }
  return eh(e, t, n);
};
function eh(e, t, n) {
  const s = n ? { ...n, async: !1, abortEarly: !0 } : { async: !1, abortEarly: !0 }, i = e._zod.bag.fallbackRun;
  let o;
  if (i ? (s[Qf] = !0, o = i({ value: t, issues: [] }, s)) : o = e._zod.run({ value: t, issues: [] }, s), o instanceof Promise)
    throw new cn();
  return o.issues.length === 0;
}
const th = async (e, t, n) => {
  const s = n ? { ...n, async: !0, abortEarly: !0 } : { async: !0, abortEarly: !0 };
  let i = e._zod.run({ value: t, issues: [] }, s);
  return i instanceof Promise && (i = await i), i.issues.length === 0;
}, nh = (e) => {
  const t = mo(e), n = (s, i, o, r) => {
    const a = o ? { ...o, direction: "backward" } : { direction: "backward" };
    return t(s, i, a, ni(n, r));
  };
  return n;
}, sh = (e) => {
  const t = mo(e), n = (s, i, o, r) => t(s, i, o, ni(n, r));
  return n;
}, ih = (e) => {
  const t = _o(e), n = async (s, i, o, r) => {
    const a = o ? { ...o, direction: "backward" } : { direction: "backward" };
    return await t(s, i, a, ni(n, r));
  };
  return n;
}, oh = (e) => {
  const t = _o(e), n = async (s, i, o, r) => await t(s, i, o, ni(n, r));
  return n;
}, rh = (e) => (t, n, s) => {
  const i = s ? { ...s, direction: "backward" } : { direction: "backward" };
  return go(e)(t, n, i);
}, ah = (e) => (t, n, s) => go(e)(t, n, s), lh = (e) => async (t, n, s) => {
  const i = s ? { ...s, direction: "backward" } : { direction: "backward" };
  return yo(e)(t, n, i);
}, ch = (e) => async (t, n, s) => yo(e)(t, n, s), uh = /^[cC][0-9a-z]{6,}$/, dh = /^[0-9a-z]+$/, fh = /^[0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25}$/, hh = /^[0-9a-vA-V]{20}$/, ph = /^[A-Za-z0-9]{27}$/, mh = /^[a-zA-Z0-9_-]{21}$/;
function _h(e) {
  return new RegExp(`^[a-zA-Z0-9_-]{${e}}$`);
}
const gh = /^P(?:(\d+W)|(?!.*W)(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+([.,]\d+)?S)?)?)$/, yh = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/, pr = (e) => e ? new RegExp(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-${e}[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$`) : /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/, vh = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/, bh = "^(?=[\\s\\S]*[\\p{Extended_Pictographic}\\p{Regional_Indicator}\\u20E3])[\\p{Extended_Pictographic}\\p{Emoji_Component}]+$";
function wh() {
  return new RegExp(bh, "u");
}
const $h = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/, kh = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/, Sh = /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/([0-9]|[1-2][0-9]|3[0-2])$/, xh = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/, Eh = /^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$/, Oh = /^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-]{2,3})?$/, Ch = /^https?$/, Th = /^\+[1-9]\d{6,14}$/, jl = "(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))";
function Ih(e) {
  return new RegExp(`^${e}$`);
}
const Ah = /* @__PURE__ */ Ih(jl);
function Ui(e) {
  const t = "(?:[01]\\d|2[0-3]):[0-5]\\d";
  return typeof e.precision == "number" ? e.precision === -1 ? `${t}` : e.precision === 0 ? `${t}:[0-5]\\d` : `${t}:[0-5]\\d\\.\\d{${e.precision}}` : e.seconds ? `${t}:[0-5]\\d(?:\\.\\d+)?` : `${t}(?::[0-5]\\d(?:\\.\\d+)?)?`;
}
function Ph(e) {
  return new RegExp(`^${Ui(e)}$`);
}
function zh(e) {
  const t = ["Z"];
  e.offset && t.push("([+-](?:[01]\\d|2[0-3]):[0-5]\\d)");
  const n = `${Ui({ precision: e.precision, seconds: !0 })}(?:${t.join("|")})`, s = e.local ? `${n}|${Ui({ precision: e.precision })}` : n;
  return new RegExp(`^${jl}T(?:${s})$`);
}
const Mh = /^[\s\S]{0,}$/, jh = /^-?\d+(?:\.\d+)?$/, Rh = /^(?:true|false)$/i, Dh = /^[^A-Z]*$/, Nh = /^[^a-z]*$/, Ye = /* @__PURE__ */ I("$ZodCheck", (e, t) => {
  var n;
  e._zod ?? (e._zod = {}), e._zod.def = t, (n = e._zod).onattach ?? (n.onattach = []);
}), vo = (e) => {
  const t = e.value;
  return !gf(t) && t.length !== void 0;
}, Ns = {
  number: "number",
  bigint: "bigint",
  object: "date"
}, Rl = /* @__PURE__ */ I("$ZodCheckLessThan", (e, t) => {
  Ye.init(e, t);
  const n = Ns[typeof t.value];
  e._zod.check = (s) => {
    (t.inclusive ? s.value <= t.value : s.value < t.value) || s.issues.push({
      origin: Ns[typeof s.value] ?? n,
      code: "too_big",
      maximum: typeof t.value == "object" ? t.value.getTime() : t.value,
      input: s.value,
      inclusive: t.inclusive,
      inst: e,
      continue: !t.abort
    });
  };
}), Dl = /* @__PURE__ */ I("$ZodCheckGreaterThan", (e, t) => {
  Ye.init(e, t);
  const n = Ns[typeof t.value];
  e._zod.check = (s) => {
    (t.inclusive ? s.value >= t.value : s.value > t.value) || s.issues.push({
      origin: Ns[typeof s.value] ?? n,
      code: "too_small",
      minimum: typeof t.value == "object" ? t.value.getTime() : t.value,
      input: s.value,
      inclusive: t.inclusive,
      inst: e,
      continue: !t.abort
    });
  };
}), Zh = /* @__PURE__ */ I("$ZodCheckMultipleOf", (e, t) => {
  Ye.init(e, t), e._zod.check = (n) => {
    if (typeof n.value != typeof t.value)
      throw new Error("Cannot mix number and bigint in multiple_of check.");
    (typeof n.value == "bigint" ? (
      // `value % 0n` throws, and nothing is a multiple of zero — the number branch already fails this way via NaN
      t.value !== BigInt(0) && n.value % t.value === BigInt(0)
    ) : yf(n.value, t.value) === 0) || n.issues.push({
      origin: typeof n.value,
      code: "not_multiple_of",
      divisor: t.value,
      input: n.value,
      inst: e,
      continue: !t.abort
    });
  };
}), Fh = /* @__PURE__ */ I("$ZodCheckNumberFormat", (e, t) => {
  var r;
  Ye.init(e, t), t.format = t.format || "float64";
  const n = (r = t.format) == null ? void 0 : r.includes("int"), s = n ? "int" : "number", [i, o] = Cl[t.format];
  e._zod.check = (a) => {
    const l = a.value;
    if (n) {
      if (!Number.isInteger(l)) {
        a.issues.push({
          expected: s,
          format: t.format,
          code: "invalid_type",
          continue: !1,
          input: l,
          inst: e
        });
        return;
      }
      if (!Number.isSafeInteger(l)) {
        l > 0 ? a.issues.push({
          input: l,
          code: "too_big",
          maximum: Number.MAX_SAFE_INTEGER,
          note: "Integers must be within the safe integer range.",
          inst: e,
          origin: s,
          inclusive: !0,
          continue: !t.abort
        }) : a.issues.push({
          input: l,
          code: "too_small",
          minimum: Number.MIN_SAFE_INTEGER,
          note: "Integers must be within the safe integer range.",
          inst: e,
          origin: s,
          inclusive: !0,
          continue: !t.abort
        });
        return;
      }
    }
    l < i && a.issues.push({
      origin: "number",
      input: l,
      code: "too_small",
      minimum: i,
      inclusive: !0,
      inst: e,
      continue: !t.abort
    }), l > o && a.issues.push({
      origin: "number",
      input: l,
      code: "too_big",
      maximum: o,
      inclusive: !0,
      inst: e,
      continue: !t.abort
    });
  };
}), Lh = /* @__PURE__ */ I("$ZodCheckMaxLength", (e, t) => {
  var n;
  Ye.init(e, t), (n = e._zod.def).when ?? (n.when = vo), e._zod.check = (s) => {
    const i = s.value, o = i.length;
    if ((typeof i == "string" && o > t.maximum ? ho(i) : o) <= t.maximum)
      return;
    const a = po(i);
    s.issues.push({
      origin: a,
      code: "too_big",
      maximum: t.maximum,
      inclusive: !0,
      input: i,
      inst: e,
      continue: !t.abort
    });
  };
}), Uh = /* @__PURE__ */ I("$ZodCheckMinLength", (e, t) => {
  var n;
  Ye.init(e, t), (n = e._zod.def).when ?? (n.when = vo), e._zod.check = (s) => {
    const i = s.value, o = i.length;
    if ((typeof i == "string" && o >= t.minimum && o < t.minimum * 2 ? ho(i) : o) >= t.minimum)
      return;
    const a = po(i);
    s.issues.push({
      origin: a,
      code: "too_small",
      minimum: t.minimum,
      inclusive: !0,
      input: i,
      inst: e,
      continue: !t.abort
    });
  };
}), Bh = /* @__PURE__ */ I("$ZodCheckLengthEquals", (e, t) => {
  var n;
  Ye.init(e, t), (n = e._zod.def).when ?? (n.when = vo), e._zod.check = (s) => {
    const i = s.value, o = i.length, r = typeof i == "string" && o >= t.length && o <= t.length * 2 ? ho(i) : o;
    if (r === t.length)
      return;
    const a = po(i), l = r > t.length;
    s.issues.push({
      origin: a,
      ...l ? { code: "too_big", maximum: t.length } : { code: "too_small", minimum: t.length },
      inclusive: !0,
      exact: !0,
      input: s.value,
      inst: e,
      continue: !t.abort
    });
  };
}), si = /* @__PURE__ */ I("$ZodCheckStringFormat", (e, t) => {
  var n, s;
  Ye.init(e, t), t.pattern ? (n = e._zod).check ?? (n.check = (i) => {
    t.pattern.lastIndex = 0, !t.pattern.test(i.value) && i.issues.push({
      origin: "string",
      code: "invalid_format",
      format: t.format,
      input: i.value,
      ...t.pattern ? { pattern: t.pattern.toString() } : {},
      inst: e,
      continue: !t.abort
    });
  }) : (s = e._zod).check ?? (s.check = () => {
  });
}), Kh = /* @__PURE__ */ I("$ZodCheckRegex", (e, t) => {
  si.init(e, t), e._zod.check = (n) => {
    t.pattern.lastIndex = 0, !t.pattern.test(n.value) && n.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "regex",
      input: n.value,
      pattern: t.pattern.toString(),
      inst: e,
      continue: !t.abort
    });
  };
}), Vh = /* @__PURE__ */ I("$ZodCheckLowerCase", (e, t) => {
  t.pattern ?? (t.pattern = Dh), si.init(e, t);
}), Jh = /* @__PURE__ */ I("$ZodCheckUpperCase", (e, t) => {
  t.pattern ?? (t.pattern = Nh), si.init(e, t);
}), Wh = /* @__PURE__ */ I("$ZodCheckIncludes", (e, t) => {
  Ye.init(e, t);
  const n = ei(t.includes), s = new RegExp(typeof t.position == "number" ? `^.{${t.position},}${n}` : n);
  t.pattern = s, e._zod.check = (i) => {
    i.value.includes(t.includes, t.position) || i.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "includes",
      includes: t.includes,
      input: i.value,
      inst: e,
      continue: !t.abort
    });
  };
}), Hh = /* @__PURE__ */ I("$ZodCheckStartsWith", (e, t) => {
  Ye.init(e, t);
  const n = new RegExp(`^${ei(t.prefix)}.*`);
  t.pattern ?? (t.pattern = n), e._zod.check = (s) => {
    s.value.startsWith(t.prefix) || s.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "starts_with",
      prefix: t.prefix,
      input: s.value,
      inst: e,
      continue: !t.abort
    });
  };
}), Gh = /* @__PURE__ */ I("$ZodCheckEndsWith", (e, t) => {
  Ye.init(e, t);
  const n = new RegExp(`.*${ei(t.suffix)}$`);
  t.pattern ?? (t.pattern = n), e._zod.check = (s) => {
    s.value.endsWith(t.suffix) || s.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "ends_with",
      suffix: t.suffix,
      input: s.value,
      inst: e,
      continue: !t.abort
    });
  };
}), Yh = /* @__PURE__ */ I("$ZodCheckOverwrite", (e, t) => {
  Ye.init(e, t), e._zod.check = (n) => {
    n.value = t.tx(n.value);
  };
});
class Xh {
  constructor(t = [], n = {}) {
    this.content = [], this.indent = 0, this.args = t, this.closed = n;
  }
  // the compiler catches a child's throw and keeps writing into this doc, so the indent has to unwind with it
  indented(t) {
    this.indent += 1;
    try {
      t(this);
    } finally {
      this.indent -= 1;
    }
  }
  write(t) {
    if (typeof t == "function") {
      t(this, { execution: "sync" }), t(this, { execution: "async" });
      return;
    }
    const s = t.split(`
`).filter((r) => r), i = Math.min(...s.map((r) => r.length - r.trimStart().length)), o = s.map((r) => r.slice(i)).map((r) => " ".repeat(this.indent * 2) + r);
    for (const r of o)
      this.content.push(r);
  }
  compile() {
    const t = Function, n = (this == null ? void 0 : this.content) ?? [""];
    return new t(...Object.keys(this.closed), `return function (${this.args.join(", ")}) {
${n.join(`
`)}
};`)(...Object.values(this.closed));
  }
}
const Qh = {
  major: 4,
  minor: 6,
  patch: 7
}, Oe = /* @__PURE__ */ I("$ZodType", (e, t) => {
  var o;
  var n;
  e ?? (e = {}), e._zod.def = t, e._zod.bag = e._zod.bag || {}, e._zod.version = Qh;
  const s = e._zod.def.checks, i = e._zod.traits.has("$ZodCheck") ? [e, ...s ?? []] : s != null && s.length ? [...s] : [];
  for (const r of i)
    for (const a of r._zod.onattach)
      a(e);
  if (i.length === 0)
    (n = e._zod).deferred ?? (n.deferred = []), (o = e._zod.deferred) == null || o.push(() => {
      e._zod.run = e._zod.parse;
    });
  else {
    const r = (l, d, u) => {
      if (l.memo)
        return l;
      let c = Rt(l), h;
      for (const y of d) {
        if (y._zod.def.when) {
          if (Pf(l) || !y._zod.def.when(l))
            continue;
        } else if (c)
          continue;
        const v = l.issues.length, _ = y._zod.check(l);
        if (_ instanceof Promise && (u == null ? void 0 : u.async) === !1)
          throw new cn();
        if (h || _ instanceof Promise)
          h = (h ?? Promise.resolve()).then(async () => {
            await _, l.issues.length !== v && (Li(l.issues, v, e), c || (c = Rt(l, v)));
          });
        else {
          if (l.issues.length === v)
            continue;
          Li(l.issues, v, e), c || (c = Rt(l, v));
        }
      }
      return h ? h.then(() => l) : l;
    }, a = (l, d, u) => {
      if (Rt(l))
        return l.aborted = !0, l;
      const c = r(d, i, u);
      if (c instanceof Promise) {
        if (u.async === !1)
          throw new cn();
        return c.then((h) => e._zod.parse(h, u));
      }
      return e._zod.parse(c, u);
    };
    e._zod.run = (l, d) => {
      if (d.skipChecks)
        return e._zod.parse(l, d);
      if (d.direction === "backward") {
        const c = e._zod.parse({ value: l.value, issues: [] }, { ...d, skipChecks: !0 });
        return c instanceof Promise ? c.then((h) => a(h, l, d)) : a(c, l, d);
      }
      const u = e._zod.parse(l, d);
      if (u instanceof Promise) {
        if (d.async === !1)
          throw new cn();
        return u.then((c) => r(c, i, d));
      }
      return r(u, i, d);
    };
  }
}, {
  // Wrappers extend this by installing a richer factory over it; reading it eagerly would defeat the laziness.
  get "~standard"() {
    return Al(this, "~standard", Zl(this));
  },
  set "~standard"(e) {
    Ht(this, "~standard", e);
  }
}), Nl = (e, t) => e.issues.length ? { issues: e.issues.map((n) => On(n, t, Xt())) } : { value: e.value };
async function qh(e, t) {
  const n = { async: !0 };
  return Nl(await e._zod.run({ value: t, issues: [] }, n), n);
}
function Zl(e) {
  return {
    validate: (t) => {
      const n = { async: !1 };
      try {
        const s = e._zod.run({ value: t, issues: [] }, n);
        if (!(s instanceof Promise))
          return Nl(s, n);
      } catch {
      }
      return qh(e, t);
    },
    vendor: "zod",
    version: 1
  };
}
const bo = /* @__PURE__ */ I("$ZodString", (e, t) => {
  Oe.init(e, t), e._zod.pattern = t.pattern ?? Mh, e._zod.parse = (n, s) => {
    if (t.coerce)
      try {
        n.value = String(n.value);
      } catch {
      }
    return typeof n.value == "string" || n.issues.push({
      expected: "string",
      code: "invalid_type",
      input: n.value,
      inst: e
    }), n;
  };
}), be = /* @__PURE__ */ I("$ZodStringFormat", (e, t) => {
  si.init(e, t), bo.init(e, t);
}), ep = /* @__PURE__ */ I("$ZodGUID", (e, t) => {
  t.pattern ?? (t.pattern = yh), be.init(e, t);
}), tp = /* @__PURE__ */ I("$ZodUUID", (e, t) => {
  if (t.version) {
    const s = {
      v1: 1,
      v2: 2,
      v3: 3,
      v4: 4,
      v5: 5,
      v6: 6,
      v7: 7,
      v8: 8
    }[t.version];
    if (s === void 0)
      throw new Error(`Invalid UUID version: "${t.version}"`);
    t.pattern ?? (t.pattern = pr(s));
  } else
    t.pattern ?? (t.pattern = pr());
  be.init(e, t);
}), np = /* @__PURE__ */ I("$ZodEmail", (e, t) => {
  t.pattern ?? (t.pattern = vh), be.init(e, t);
}), Fl = 1, Zs = 2;
function Ll(e) {
  try {
    return typeof URL < "u" && typeof URL.canParse == "function" ? URL.canParse(e) : (new URL(e), !0);
  } catch {
    return !1;
  }
}
function sp(e, t) {
  return !("normalize" in t) && !("hostname" in t) && !("protocol" in t) ? Ll(e) || Zs : ip(e, t);
}
function ip(e, t) {
  var n;
  if (!t.normalize && ((n = t.protocol) == null ? void 0 : n.source) === Ch.source && !/^https?:\/\//i.test(e))
    return Fl;
  try {
    if (typeof URL < "u") {
      const s = URL;
      if (typeof s.parse == "function")
        return s.parse(e) ?? Zs;
    }
    return new URL(e);
  } catch {
    return Zs;
  }
}
const op = /[\t\n\r]/g;
function mr(e) {
  return e.replace(op, "");
}
function rp(e, t) {
  return t.lastIndex = 0, t.test(e.hostname);
}
function ap(e, t) {
  return t.lastIndex = 0, t.test(e.protocol.endsWith(":") ? e.protocol.slice(0, -1) : e.protocol);
}
const lp = /* @__PURE__ */ I("$ZodURL", (e, t) => {
  be.init(e, t), e._zod.check = (n) => {
    try {
      const s = n.value.trim(), i = sp(s, t);
      if (i === Fl) {
        n.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid URL format",
          input: n.value,
          inst: e,
          continue: !t.abort
        });
        return;
      }
      if (i === Zs) {
        n.issues.push({
          code: "invalid_format",
          format: "url",
          input: n.value,
          inst: e,
          continue: !t.abort
        });
        return;
      }
      if (i === !0) {
        n.value = mr(s);
        return;
      }
      t.hostname && !rp(i, t.hostname) && n.issues.push({
        code: "invalid_format",
        format: "url",
        note: "Invalid hostname",
        pattern: t.hostname.source,
        input: n.value,
        inst: e,
        continue: !t.abort
      }), t.protocol && !ap(i, t.protocol) && n.issues.push({
        code: "invalid_format",
        format: "url",
        note: "Invalid protocol",
        pattern: t.protocol.source,
        input: n.value,
        inst: e,
        continue: !t.abort
      }), n.value = t.normalize ? i.href : mr(s);
      return;
    } catch {
      n.issues.push({
        code: "invalid_format",
        format: "url",
        input: n.value,
        inst: e,
        continue: !t.abort
      });
    }
  };
}), cp = /* @__PURE__ */ I("$ZodEmoji", (e, t) => {
  t.pattern ?? (t.pattern = wh()), be.init(e, t);
}), up = /* @__PURE__ */ I("$ZodNanoID", (e, t) => {
  if (t.length !== void 0 && (!Number.isInteger(t.length) || t.length < 1))
    throw new Error(`Invalid nanoid length: ${t.length}`);
  t.pattern ?? (t.pattern = t.length === void 0 ? mh : _h(t.length)), be.init(e, t);
}), dp = /* @__PURE__ */ I("$ZodCUID", (e, t) => {
  t.pattern ?? (t.pattern = uh), be.init(e, t);
}), fp = /* @__PURE__ */ I("$ZodCUID2", (e, t) => {
  t.pattern ?? (t.pattern = dh), be.init(e, t);
}), hp = /* @__PURE__ */ I("$ZodULID", (e, t) => {
  t.pattern ?? (t.pattern = fh), be.init(e, t);
}), pp = /* @__PURE__ */ I("$ZodXID", (e, t) => {
  t.pattern ?? (t.pattern = hh), be.init(e, t);
}), mp = /* @__PURE__ */ I("$ZodKSUID", (e, t) => {
  t.pattern ?? (t.pattern = ph), be.init(e, t);
}), _p = /* @__PURE__ */ I("$ZodISODateTime", (e, t) => {
  t.pattern ?? (t.pattern = zh(t)), be.init(e, t);
}), gp = /* @__PURE__ */ I("$ZodISODate", (e, t) => {
  t.pattern ?? (t.pattern = Ah), be.init(e, t);
}), yp = /* @__PURE__ */ I("$ZodISOTime", (e, t) => {
  t.pattern ?? (t.pattern = Ph(t)), be.init(e, t);
}), vp = /* @__PURE__ */ I("$ZodISODuration", (e, t) => {
  t.pattern ?? (t.pattern = gh), be.init(e, t);
}), bp = /* @__PURE__ */ I("$ZodIPv4", (e, t) => {
  t.pattern ?? (t.pattern = $h), be.init(e, t);
}), wp = /^[0-9a-fA-F:.]+$/;
function Ul(e) {
  return wp.test(e) ? Ll(`http://[${e}]`) : !1;
}
const $p = /* @__PURE__ */ I("$ZodIPv6", (e, t) => {
  t.pattern ?? (t.pattern = kh), be.init(e, t), e._zod.check = (n) => {
    Ul(n.value) || n.issues.push({
      code: "invalid_format",
      format: "ipv6",
      input: n.value,
      inst: e,
      continue: !t.abort
    });
  };
}), kp = /* @__PURE__ */ I("$ZodCIDRv4", (e, t) => {
  t.pattern ?? (t.pattern = Sh), be.init(e, t);
});
function Sp(e) {
  const t = e.split("/");
  if (t.length !== 2)
    return !1;
  const [n, s] = t;
  if (!s)
    return !1;
  const i = Number(s);
  return `${i}` !== s || i < 0 || i > 128 ? !1 : Ul(n);
}
const xp = /* @__PURE__ */ I("$ZodCIDRv6", (e, t) => {
  t.pattern ?? (t.pattern = xh), be.init(e, t), e._zod.check = (n) => {
    Sp(n.value) || n.issues.push({
      code: "invalid_format",
      format: "cidrv6",
      input: n.value,
      inst: e,
      continue: !t.abort
    });
  };
});
function Bl(e) {
  if (e === "")
    return !0;
  if (/\s/.test(e) || e.length % 4 !== 0)
    return !1;
  try {
    return atob(e), !0;
  } catch {
    return !1;
  }
}
const Kl = /^[0-9a-zA-Z+/]*={0,2}$/, Ep = /* @__PURE__ */ I("$ZodBase64", (e, t) => {
  t.pattern ?? (t.pattern = Kl), be.init(e, t), e._zod.check = (n) => {
    Bl(n.value) || n.issues.push({
      code: "invalid_format",
      format: "base64",
      input: n.value,
      inst: e,
      continue: !t.abort
    });
  };
}), wo = /^[A-Za-z0-9_-]*$/;
function Op(e) {
  if (!wo.test(e))
    return !1;
  const t = e.replace(/[-_]/g, (s) => s === "-" ? "+" : "/"), n = t.padEnd(Math.ceil(t.length / 4) * 4, "=");
  return Bl(n);
}
const Cp = /* @__PURE__ */ I("$ZodBase64URL", (e, t) => {
  t.pattern ?? (t.pattern = wo), be.init(e, t), e._zod.check = (n) => {
    Op(n.value) || n.issues.push({
      code: "invalid_format",
      format: "base64url",
      input: n.value,
      inst: e,
      continue: !t.abort
    });
  };
}), Tp = /* @__PURE__ */ I("$ZodE164", (e, t) => {
  t.pattern ?? (t.pattern = Th), be.init(e, t);
});
function Ip(e, t = null) {
  try {
    const n = e.split(".");
    if (n.length !== 3)
      return !1;
    const [s] = n;
    if (!s)
      return !1;
    const i = JSON.parse(atob(s));
    return !("typ" in i && (i == null ? void 0 : i.typ) !== "JWT" || !i.alg || t && (!("alg" in i) || i.alg !== t));
  } catch {
    return !1;
  }
}
const Ap = /* @__PURE__ */ I("$ZodJWT", (e, t) => {
  be.init(e, t), e._zod.check = (n) => {
    Ip(n.value, t.alg) || n.issues.push({
      code: "invalid_format",
      format: "jwt",
      input: n.value,
      inst: e,
      continue: !t.abort
    });
  };
}), Vl = /* @__PURE__ */ I("$ZodNumber", (e, t) => {
  Oe.init(e, t), e._zod.pattern = jh, e._zod.parse = (n, s) => {
    if (t.coerce)
      try {
        n.value = Number(n.value);
      } catch {
      }
    const i = n.value;
    if (typeof i == "number" && !Number.isNaN(i) && Number.isFinite(i))
      return n;
    const o = typeof i == "number" ? Number.isNaN(i) ? "NaN" : Number.isFinite(i) ? void 0 : String(i) : void 0;
    return n.issues.push({
      expected: "number",
      code: "invalid_type",
      input: i,
      inst: e,
      ...o ? { received: o } : {}
    }), n;
  };
}), Pp = /* @__PURE__ */ I("$ZodNumberFormat", (e, t) => {
  Fh.init(e, t), Vl.init(e, t);
}), zp = /* @__PURE__ */ I("$ZodBoolean", (e, t) => {
  Oe.init(e, t), e._zod.pattern = Rh, e._zod.parse = (n, s) => {
    if (t.coerce)
      try {
        n.value = !!n.value;
      } catch {
      }
    const i = n.value;
    return typeof i == "boolean" || n.issues.push({
      expected: "boolean",
      code: "invalid_type",
      input: i,
      inst: e
    }), n;
  };
}), Mp = /* @__PURE__ */ I("$ZodUnknown", (e, t) => {
  Oe.init(e, t), e._zod.parse = (n) => n;
}), jp = /* @__PURE__ */ I("$ZodNever", (e, t) => {
  Oe.init(e, t), e._zod.parse = (n, s) => (n.issues.push({
    expected: "never",
    code: "invalid_type",
    input: n.value,
    inst: e
  }), n);
});
function Rp(e, t) {
  const n = ur(e._zod.def.checks);
  if (!n.length)
    return;
  const s = Math.min(...n.map((o) => o[0])), i = e._zod.parse;
  e._zod.parse = (o, r) => {
    const a = t(o.value);
    if (a > s && !(r != null && r.skipChecks) && (r == null ? void 0 : r.direction) !== "backward") {
      for (const [l, d] of ur(e._zod.def.checks))
        if (a > l && d._zod.def.when(o)) {
          const u = o.issues.length;
          return d._zod.check(o), o.issues[u].continue = !1, Li(o.issues, u, e), o;
        }
    }
    return i(o, r);
  };
}
const Dp = (e) => Array.isArray(e) ? e.length : -1;
function _r(e, t, n) {
  e.issues.length && t.issues.push(...Il(n, e.issues)), t.value[n] = e.value;
}
const Np = /* @__PURE__ */ I("$ZodArray", (e, t) => {
  Oe.init(e, t);
  const n = It.memoizer;
  n == null || n.attach(e), e._zod.parse = (s, i) => {
    const o = s.value;
    if (!Array.isArray(o))
      return s.issues.push({
        expected: "array",
        code: "invalid_type",
        input: o,
        inst: e
      }), s;
    s.value = n ? n.alloc(e, s, Array(o.length), i) : Array(o.length);
    const r = [], a = i == null ? void 0 : i.abortEarly;
    for (let l = 0; l < o.length; l++) {
      const d = o[l], u = t.element._zod.run({
        value: d,
        issues: []
      }, i);
      if (u instanceof Promise)
        r.push(u.then((c) => _r(c, s, l)));
      else if (_r(u, s, l), a && u.issues.length !== 0 && Rt(u))
        break;
    }
    return r.length ? Promise.all(r).then(() => s) : s;
  }, Rp(e, Dp);
});
function Fs(e, t, n, s, i, o) {
  const r = n in s, a = o === "optional";
  if (!(!r && a && i === "optional")) {
    if (e.issues.length) {
      if (i !== void 0 && a && !r)
        return;
      t.issues.push(...Il(n, e.issues));
    }
    if (!r && i === void 0) {
      e.issues.length || t.issues.push({
        code: "invalid_type",
        expected: "nonoptional",
        input: void 0,
        path: [n]
      });
      return;
    }
    e.value === void 0 ? (r || i === "defaulted" && !a) && (t.value[n] = void 0) : t.value[n] = e.value;
  }
}
const Zp = [];
function Jl(e) {
  var r, a, l, d;
  const t = Object.keys(e.shape), n = Object.getOwnPropertySymbols(e.shape), s = n.length ? n : Zp, i = s.length ? [...t, ...s] : t;
  for (const u of i)
    if (!((d = (l = (a = (r = e.shape) == null ? void 0 : r[u]) == null ? void 0 : a._zod) == null ? void 0 : l.traits) != null && d.has("$ZodType")))
      throw new Error(`Invalid element at key "${String(u)}": expected a Zod schema`);
  const o = Sf(e.shape);
  return {
    ...e,
    allKeys: i,
    symbolKeys: s,
    // string-only: handleCatchall matches it against `for...in`, which never yields a symbol
    keySet: new Set(t),
    numKeys: t.length,
    optionalKeys: new Set(o)
  };
}
function Wl(e, t, n, s, i, o, r) {
  const a = [], l = i.keySet, d = i.catchall._zod, u = d.def.type, c = d.optin, h = d.optout;
  let y = 0;
  for (const v in t) {
    if (r && n.issues.length !== y) {
      if (Rt(n, y))
        break;
      y = n.issues.length;
    }
    if (l.has(v))
      continue;
    if (v === "__proto__") {
      u === "never" && a.push(v);
      continue;
    }
    if (u === "never") {
      a.push(v);
      continue;
    }
    const _ = d.run({ value: t[v], issues: [] }, s);
    _ instanceof Promise ? e.push(_.then((m) => Fs(m, n, v, t, c, h))) : Fs(_, n, v, t, c, h);
  }
  return a.length && n.issues.push({
    code: "unrecognized_keys",
    keys: a,
    input: t,
    inst: o,
    // Describes the shape of the input, not the validity of the parsed value, so it never aborts. The parse still fails; the schema's own checks just get to run first, and an enclosing intersection can reconcile the key against a sibling operand.
    continue: !0
  }), e.length ? Promise.all(e).then(() => n) : n;
}
const Fp = /* @__PURE__ */ I("$ZodObject", (e, t) => {
  Oe.init(e, t);
  const n = Object.getOwnPropertyDescriptor(t, "shape"), s = n != null && n.get ? n.get.raw : t.shape ?? {};
  if (s) {
    const d = () => {
      const u = { ...s };
      return Object.defineProperty(t, "shape", { value: u }), d.raw = u, u;
    };
    d.raw = s, Object.defineProperty(t, "shape", { get: d });
  }
  const i = uo(() => Jl(t));
  fe(e, "propValues", (d) => {
    const u = d.def.shape, c = {};
    for (const h in u) {
      const y = u[h]._zod;
      if (y.values) {
        Object.prototype.hasOwnProperty.call(c, h) || hn(c, h, /* @__PURE__ */ new Set());
        for (const v of y.values)
          c[h].add(v);
        y.optin !== void 0 && c[h].add(void 0);
      }
    }
    return c;
  });
  const o = Ds, r = t.catchall;
  let a;
  const l = It.memoizer;
  l == null || l.attach(e), e._zod.parse = (d, u) => {
    a ?? (a = i.value);
    const c = d.value;
    if (!o(c))
      return d.issues.push({
        expected: "object",
        code: "invalid_type",
        input: c,
        inst: e
      }), d;
    d.value = l ? l.alloc(e, d, {}, u) : {};
    const h = [], y = a.shape, v = u == null ? void 0 : u.abortEarly;
    let _ = d.issues.length;
    for (const m of a.allKeys) {
      if (v && d.issues.length !== _) {
        if (Rt(d, _))
          break;
        _ = d.issues.length;
      }
      if (m === "__proto__")
        continue;
      const p = y[m], f = p._zod.optin, x = p._zod.optout, F = p._zod.run({ value: c[m], issues: [] }, u);
      F instanceof Promise ? h.push(F.then((B) => Fs(B, d, m, c, f, x))) : Fs(F, d, m, c, f, x);
    }
    return r ? Wl(h, c, d, u, i.value, e, v === !0) : h.length ? Promise.all(h).then(() => d) : d;
  };
}), Lp = /* @__PURE__ */ I("$ZodObjectJIT", (e, t) => {
  Fp.init(e, t);
  const n = e._zod.parse, s = uo(() => Jl(t)), i = It.memoizer, o = (y) => {
    var B, k;
    const v = s.value, _ = v.symbolKeys, m = new Xh(["payload", "ctx"], { shape: y, inst: e, memo: i, syms: _ }), p = (z) => `shape[${z}]._zod.run({ value: input[${z}], issues: [] }, ctx)`, f = (z, L) => `
          let ${z}_ab = false;
          for (let i = 0; i < ${z}.issues.length; i++) {
            const iss = ${z}.issues[i];
            iss.path = iss.path ? [${L}, ...iss.path] : [${L}];
            payload.issues.push(iss);
            if (iss.continue !== true) ${z}_ab = true;
          }
          if (${z}_ab && ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }`;
    m.write("const input = payload.value;");
    const x = /* @__PURE__ */ Object.create(null);
    let F = 0;
    for (const z of v.allKeys)
      x[z] = `key_${F++}`;
    m.write(i ? "const newResult = memo.alloc(inst, payload, {}, ctx);" : "const newResult = {};");
    for (const z of v.allKeys) {
      if (z === "__proto__")
        continue;
      const L = x[z], W = typeof z == "symbol" ? `syms[${_.indexOf(z)}]` : bf(z), ne = `${W} in input`, ue = y[z], ie = (B = ue == null ? void 0 : ue._zod) == null ? void 0 : B.optin, we = ie !== void 0, st = ((k = ue == null ? void 0 : ue._zod) == null ? void 0 : k.optout) === "optional";
      if (m.write(`const ${L} = ${p(W)};`), we && st) {
        const oe = ie === "optional" ? `${L}_present` : `${L}.value !== undefined || ${L}_present`;
        m.write(`
        const ${L}_present = ${ne};
        if (!${L}.issues.length || ${L}_present) {
          if (${L}.issues.length) {${f(L, W)}
          }

          if (${oe}) {
            newResult[${W}] = ${L}.value;
          }
        }

      `);
      } else we ? (m.write(`
        if (${L}.issues.length) {${f(L, W)}
        }
      `), ie === "defaulted" ? m.write(`newResult[${W}] = ${L}.value;`) : m.write(`
        if (${L}.value !== undefined || ${ne}) {
          newResult[${W}] = ${L}.value;
        }
      `)) : m.write(`
        const ${L}_present = ${ne};
        if (${L}.issues.length) {${f(L, W)}
        }
        if (!${L}_present && !${L}.issues.length) {
          payload.issues.push({
            code: "invalid_type",
            expected: "nonoptional",
            input: undefined,
            path: [${W}]
          });
          if (ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }
        }

        if (${L}_present) {
          newResult[${W}] = ${L}.value;
        }

      `);
    }
    return m.write("payload.value = newResult;"), m.write("return payload;"), m.compile();
  };
  let r;
  const a = Ds, l = !It.jitless, u = l && $f.value, c = t.catchall;
  let h;
  e._zod.parse = (y, v) => {
    h ?? (h = s.value);
    const _ = y.value;
    return a(_) ? l && u && (v == null ? void 0 : v.async) === !1 && v.jitless !== !0 ? (r || (r = o(t.shape)), y = r(y, v), c ? Wl([], _, y, v, h, e, (v == null ? void 0 : v.abortEarly) === !0) : y) : n(y, v) : (y.issues.push({
      expected: "object",
      code: "invalid_type",
      input: _,
      inst: e
    }), y);
  };
});
function gr(e, t, n, s) {
  for (const o of e)
    if (o.issues.length === 0)
      return t.value = o.value, t;
  const i = e.filter((o) => !Rt(o));
  return i.length === 1 ? (t.value = i[0].value, i[0]) : (t.issues.push({
    code: "invalid_union",
    input: t.value,
    inst: n,
    errors: e.map((o) => o.issues.map((r) => On(r, s, Xt())))
  }), t);
}
const Up = /* @__PURE__ */ I("$ZodUnion", (e, t) => {
  Oe.init(e, t), fe(e, "optin", (s) => s.def.options.some((i) => i._zod.optin === "defaulted") ? "defaulted" : s.def.options.some((i) => i._zod.optin !== void 0) ? "optional" : void 0), fe(e, "optout", (s) => s.def.options.some((i) => i._zod.optout === "optional") ? "optional" : void 0), fe(e, "values", (s) => {
    if (s.def.options.every((i) => i._zod.values))
      return new Set(s.def.options.flatMap((i) => Array.from(i._zod.values)));
  }), fe(e, "pattern", (s) => {
    if (s.def.options.every((i) => i._zod.pattern)) {
      const i = s.def.options.map((o) => o._zod.pattern);
      return new RegExp(`^(${i.map((o) => fo(o.source)).join("|")})$`);
    }
  });
  const n = t.options.length === 1 ? t.options[0]._zod.run : null;
  e._zod.parse = (s, i) => {
    if (n)
      return n(s, i);
    let o = !1;
    const r = [];
    for (const a of t.options) {
      const l = a._zod.run({
        value: s.value,
        issues: []
      }, i);
      if (l instanceof Promise)
        r.push(l), o = !0;
      else {
        if (l.issues.length === 0)
          return l;
        r.push(l);
      }
    }
    return o ? Promise.all(r).then((a) => gr(a, s, e, i)) : gr(r, s, e, i);
  };
}), Bp = /* @__PURE__ */ I("$ZodIntersection", (e, t) => {
  Oe.init(e, t), e._zod.parse = (n, s) => {
    const i = n.value, o = t.left._zod.run({ value: i, issues: [] }, s), r = t.right._zod.run({ value: i, issues: [] }, s);
    return o instanceof Promise || r instanceof Promise ? Promise.all([o, r]).then(([l, d]) => yr(n, l, d)) : yr(n, o, r);
  };
});
function Bi(e, t) {
  if (e === t)
    return { valid: !0, data: e };
  if (e instanceof Date && t instanceof Date && +e == +t)
    return { valid: !0, data: e };
  if (ns(e) && ns(t)) {
    const n = Object.keys(t), s = Object.keys(e).filter((o) => n.indexOf(o) !== -1), i = { ...e, ...t };
    Object.prototype.hasOwnProperty.call(i, "__proto__") && delete i.__proto__;
    for (const o of s) {
      if (o === "__proto__")
        continue;
      const r = Bi(e[o], t[o]);
      if (!r.valid)
        return {
          valid: !1,
          mergeErrorPath: [o, ...r.mergeErrorPath]
        };
      i[o] = r.data;
    }
    return { valid: !0, data: i };
  }
  if (Array.isArray(e) && Array.isArray(t)) {
    if (e.length !== t.length)
      return { valid: !1, mergeErrorPath: [] };
    const n = [];
    for (let s = 0; s < e.length; s++) {
      const i = e[s], o = t[s], r = Bi(i, o);
      if (!r.valid)
        return {
          valid: !1,
          mergeErrorPath: [s, ...r.mergeErrorPath]
        };
      n.push(r.data);
    }
    return { valid: !0, data: n };
  }
  return { valid: !1, mergeErrorPath: [] };
}
function yr(e, t, n) {
  const s = /* @__PURE__ */ new Map();
  let i;
  const o = /* @__PURE__ */ new Map(), r = (d, u) => {
    var h, y;
    let c;
    if (d.code === "unrecognized_keys" && !((h = d.path) != null && h.length))
      i ?? (i = d), c = d.keys;
    else if (d.code === "invalid_key" && d.origin === "record" && ((y = d.path) == null ? void 0 : y.length) === 1) {
      const v = String(d.path[0]);
      o.has(v) || o.set(v, d), c = [v];
    } else
      return !1;
    for (const v of c)
      s.has(v) || s.set(v, {}), s.get(v)[u] = !0;
    return !0;
  };
  for (const d of t.issues)
    r(d, "l") || e.issues.push(d);
  for (const d of n.issues)
    r(d, "r") || e.issues.push(d);
  const a = [...s].filter(([, d]) => d.l && d.r).map(([d]) => d);
  if (a.length) {
    const d = i ? a.filter((u) => i.keys.includes(u)) : [];
    d.length && e.issues.push({ ...i, keys: d });
    for (const u of a)
      !d.includes(u) && o.has(u) && e.issues.push(o.get(u));
  }
  const l = Bi(t.value, n.value);
  if (!l.valid) {
    if (Rt(e))
      return e;
    throw new Error(`Unmergable intersection. Error path: ${JSON.stringify(l.mergeErrorPath)}`);
  }
  return e.value = l.data, e;
}
const Kp = /* @__PURE__ */ I("$ZodEnum", (e, t) => {
  Oe.init(e, t);
  const n = Zi(t.entries), s = new Set(n);
  e._zod.values = s, fe(e, "pattern", (i) => {
    const o = Zi(i.def.entries).filter((r) => kf.has(typeof r));
    return new RegExp(o.length ? `^(${o.map((r) => ei(r.toString())).join("|")})$` : "^[^\\s\\S]$");
  }), e._zod.parse = (i, o) => {
    const r = i.value;
    return s.has(r) || i.issues.push({
      code: "invalid_value",
      values: n,
      input: r,
      inst: e
    }), i;
  };
}), Vp = /* @__PURE__ */ I("$ZodTransform", (e, t) => {
  var n;
  Oe.init(e, t), e._zod.optin = "optional", (n = It.memoizer) == null || n.guard(e), e._zod.parse = (s, i) => {
    if (i.direction === "backward")
      throw new zl(e.constructor.name);
    const o = t.transform(s.value, s);
    if (i.async)
      return (o instanceof Promise ? o : Promise.resolve(o)).then((a) => (s.value = a, s));
    if (o instanceof Promise)
      throw new cn();
    return s.value = o, s;
  };
});
function vr(e, t) {
  return e.value = t.issues.length ? void 0 : t.value, e;
}
const Hl = /* @__PURE__ */ I("$ZodOptional", (e, t) => {
  Oe.init(e, t), fe(e, "optin", (n) => n.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional"), e._zod.optout = "optional", fe(e, "values", (n) => {
    const s = n.def.innerType._zod.values;
    return s ? /* @__PURE__ */ new Set([...s, void 0]) : void 0;
  }), fe(e, "pattern", (n) => {
    const s = n.def.innerType._zod.pattern;
    return s ? new RegExp(`^(${fo(s.source)})?$`) : void 0;
  }), e._zod.parse = (n, s) => {
    if (n.value === void 0) {
      if (t.innerType._zod.optin !== "defaulted")
        return n;
      const i = t.innerType._zod.run({ value: n.value, issues: [] }, s);
      return i instanceof Promise ? i.then((o) => vr(n, o)) : vr(n, i);
    }
    return t.innerType._zod.run(n, s);
  };
}), Jp = /* @__PURE__ */ I("$ZodExactOptional", (e, t) => {
  Hl.init(e, t), fe(e, "values", (n) => n.def.innerType._zod.values), fe(e, "pattern", (n) => n.def.innerType._zod.pattern), e._zod.parse = (n, s) => t.innerType._zod.run(n, s);
}), Wp = /* @__PURE__ */ I("$ZodNullable", (e, t) => {
  Oe.init(e, t), fe(e, "optin", (n) => n.def.innerType._zod.optin), fe(e, "optout", (n) => n.def.innerType._zod.optout), fe(e, "pattern", (n) => {
    const s = n.def.innerType._zod.pattern;
    return s ? new RegExp(`^(${fo(s.source)}|null)$`) : void 0;
  }), fe(e, "values", (n) => n.def.innerType._zod.values ? /* @__PURE__ */ new Set([...n.def.innerType._zod.values, null]) : void 0), e._zod.parse = (n, s) => n.value === null ? n : t.innerType._zod.run(n, s);
}), Hp = /* @__PURE__ */ I("$ZodDefault", (e, t) => {
  Oe.init(e, t), e._zod.optin = "defaulted", fe(e, "values", (n) => n.def.innerType._zod.values), e._zod.parse = (n, s) => {
    if (s.direction === "backward")
      return t.innerType._zod.run(n, s);
    if (n.value === void 0)
      return n.value = t.defaultValue, n;
    const i = t.innerType._zod.run(n, s);
    return i instanceof Promise ? i.then((o) => br(o, t)) : br(i, t);
  };
});
function br(e, t) {
  return e.value === void 0 && (e.value = t.defaultValue), e;
}
const Gp = /* @__PURE__ */ I("$ZodPrefault", (e, t) => {
  Oe.init(e, t), e._zod.optin = "defaulted", fe(e, "values", (n) => n.def.innerType._zod.values), e._zod.parse = (n, s) => (s.direction === "backward" || n.value === void 0 && (n.value = t.defaultValue), t.innerType._zod.run(n, s));
}), Yp = /* @__PURE__ */ I("$ZodNonOptional", (e, t) => {
  Oe.init(e, t), fe(e, "values", (n) => {
    const s = n.def.innerType._zod.values;
    return s ? new Set([...s].filter((i) => i !== void 0)) : void 0;
  }), e._zod.parse = (n, s) => {
    const i = t.innerType._zod.run(n, s);
    return i instanceof Promise ? i.then((o) => wr(o, e)) : wr(i, e);
  };
});
function wr(e, t) {
  return !e.issues.length && e.value === void 0 && e.issues.push({
    code: "invalid_type",
    expected: "nonoptional",
    input: e.value,
    inst: t
  }), e;
}
function $r(e, t, n, s) {
  return t.issues.length ? (e.value = n.catchValue({
    ...t,
    value: e.value,
    error: {
      issues: t.issues.map((i) => On(i, s, Xt()))
    },
    input: e.value
  }), e) : (e.value = t.value, t.memo && (e.memo = !0), e);
}
const Xp = /* @__PURE__ */ I("$ZodCatch", (e, t) => {
  Oe.init(e, t), fe(e, "optin", (n) => n.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional"), fe(e, "optout", (n) => n.def.innerType._zod.optout), fe(e, "values", (n) => n.def.innerType._zod.values), e._zod.parse = (n, s) => {
    if (s.direction === "backward")
      return t.innerType._zod.run(n, s);
    const i = t.innerType._zod.run({ value: n.value, issues: [] }, s);
    return i instanceof Promise ? i.then((o) => $r(n, o, t, s)) : $r(n, i, t, s);
  };
}), Qp = /* @__PURE__ */ I("$ZodPipe", (e, t) => {
  Oe.init(e, t), fe(e, "values", (n) => n.def.in._zod.values), fe(e, "optin", (n) => n.def.in._zod.optin), fe(e, "optout", (n) => n.def.out._zod.optout), fe(e, "propValues", (n) => n.def.in._zod.propValues), e._zod.parse = (n, s) => {
    if (s.direction === "backward") {
      const o = t.out._zod.run(n, s);
      return o instanceof Promise ? o.then((r) => ms(r, t.in, s)) : ms(o, t.in, s);
    }
    const i = t.in._zod.run(n, s);
    return i instanceof Promise ? i.then((o) => ms(o, t.out, s)) : ms(i, t.out, s);
  };
});
function ms(e, t, n) {
  return e.issues.some((s) => s.code !== "unrecognized_keys") ? (e.aborted = !0, e) : t._zod.run({ value: e.value, issues: e.issues }, n);
}
const qp = /* @__PURE__ */ I("$ZodReadonly", (e, t) => {
  Oe.init(e, t), fe(e, "propValues", (n) => n.def.innerType._zod.propValues), fe(e, "values", (n) => n.def.innerType._zod.values), fe(e, "optin", (n) => {
    var s, i;
    return (i = (s = n.def.innerType) == null ? void 0 : s._zod) == null ? void 0 : i.optin;
  }), fe(e, "optout", (n) => {
    var s, i;
    return (i = (s = n.def.innerType) == null ? void 0 : s._zod) == null ? void 0 : i.optout;
  }), e._zod.parse = (n, s) => {
    if (s.direction === "backward")
      return t.innerType._zod.run(n, s);
    const i = t.innerType._zod.run(n, s);
    return i instanceof Promise ? i.then(kr) : kr(i);
  };
});
function kr(e) {
  return e.memo || (e.value = Object.freeze(e.value)), e;
}
const em = /* @__PURE__ */ I("$ZodCustom", (e, t) => {
  Ye.init(e, t), Oe.init(e, t), e._zod.parse = (n, s) => n, e._zod.check = (n) => {
    const s = n.value, i = t.fn(s);
    if (i instanceof Promise)
      return i.then((o) => Sr(o, n, s, e));
    Sr(i, n, s, e);
  };
});
function Sr(e, t, n, s) {
  if (!e) {
    const i = {
      code: "custom",
      input: n,
      inst: s,
      // incorporates params.error into issue reporting
      path: [...s._zod.def.path ?? []],
      // incorporates params.error into issue reporting
      continue: !s._zod.def.abort
      // params: inst._zod.def.params,
    };
    s._zod.def.params && (i.params = s._zod.def.params), t.issues.push(ss(i));
  }
}
class tm extends Error {
  constructor() {
    super("Cannot parse a reference cycle that closes through a transform"), this.name = "ZodCyclicError";
  }
}
const Ki = "~memo", xr = [];
function Gl(e) {
  return e !== null && typeof e == "object";
}
function bi(e) {
  return e.map((t) => t.path ? { ...t, path: t.path.slice() } : { ...t });
}
const Yl = /* @__PURE__ */ new WeakMap(), Rn = 0, Es = 1, Wn = 2;
function Os(e, t, n) {
  const s = Yl.get(e);
  if (s !== void 0)
    return s ? Wn : Rn;
  if (t.has(e))
    return Wn;
  t.add(e);
  let i = Rn;
  const o = (u) => {
    if (i !== Wn && (u != null && u._zod)) {
      const c = Os(u, t);
      c > i && (i = c);
    }
  }, r = (u, c) => {
    var y;
    let h = Rn;
    for (const v of Reflect.ownKeys(u)) {
      const _ = Object.getOwnPropertyDescriptor(u, v);
      if (!_.enumerable)
        continue;
      const m = _.get ? Es : (y = _.value) != null && y._zod ? Os(_.value, t) : Rn;
      m > h && (h = m);
    }
    return h;
  }, a = (u) => {
    u > i && (i = u);
  }, l = e._zod.def;
  switch (l.type) {
    case "object": {
      const u = $l(l);
      a(u ? r(u) : Es), o(l.catchall);
      break;
    }
    case "array":
      o(l.element);
      break;
    case "tuple":
      for (const u of l.items)
        o(u);
      o(l.rest);
      break;
    case "record":
    case "map":
      o(l.keyType), o(l.valueType);
      break;
    case "set":
      o(l.valueType);
      break;
    case "union":
      for (const u of l.options)
        o(u);
      break;
    case "intersection":
      o(l.left), o(l.right);
      break;
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "catch":
    case "readonly":
    case "nonoptional":
    case "promise":
    case "success":
      o(l.innerType);
      break;
    case "pipe":
      o(l.in), o(l.out);
      break;
    case "function":
      o(l.input), o(l.output);
      break;
    // `$ZodLazy` caches its inner on the def, so a resolved edge is followed exactly
    case "lazy": {
      const u = l._cachedInner ?? void 0;
      a(u ? Os(u, t) : Es);
      break;
    }
    // a leaf by choice: `parts` are regex fragments, not data positions
    case "template_literal":
    // leaves
    case "string":
    case "number":
    case "int":
    case "boolean":
    case "bigint":
    case "symbol":
    case "undefined":
    case "null":
    case "void":
    case "never":
    case "any":
    case "unknown":
    case "date":
    case "nan":
    case "enum":
    case "literal":
    case "file":
    case "transform":
    case "custom":
      break;
    default:
      for (const u in l) {
        const c = Object.getOwnPropertyDescriptor(l, u);
        if (!c || c.get)
          continue;
        const h = c.value;
        if (!(!h || typeof h != "object")) {
          if (h._zod)
            o(h);
          else if (Array.isArray(h))
            for (const y of h)
              o(y);
        }
      }
  }
  return t.delete(e), nm(e, i);
}
function nm(e, t) {
  return t !== Es && Yl.set(e, t === Wn), t;
}
function sm(e, t) {
  let n = e.buckets.get(t);
  return n || (n = /* @__PURE__ */ new WeakMap(), e.buckets.set(t, n)), n;
}
let _s;
const gs = [], im = {
  alloc(e, t, n) {
    const s = _s;
    if (!s)
      return n;
    _s = void 0;
    const i = { value: n, issues: null };
    return s.set(t.value, i), gs.push(i), n;
  },
  guard(e) {
    var t;
    (t = e._zod).deferred ?? (t.deferred = []), e._zod.deferred.push(() => {
      const n = e._zod.parse, s = (i, o) => {
        if (o.direction !== "backward" && rm(o, i.value))
          throw new tm();
        return n(i, o);
      };
      e._zod.parse = s, e._zod.run === n && (e._zod.run = s);
    });
  },
  attach(e) {
    var t;
    let n, s = !1, i, o;
    (t = e._zod).deferred ?? (t.deferred = []), e._zod.deferred.push(() => {
      const r = e._zod.parse, a = (l, d) => {
        if (n === void 0) {
          const p = Os(e, /* @__PURE__ */ new Set());
          if (p === Rn)
            return e._zod.parse = r, e._zod.run === a && (e._zod.run = r), r(l, d);
          p === Wn || s ? n = !0 : s = !0;
        }
        const u = l.value;
        if (!Gl(u))
          return r(l, d);
        let c = d[Ki];
        c || (c = { buckets: /* @__PURE__ */ new WeakMap(), backEdges: void 0 }, d[Ki] = c);
        let h;
        i === d ? h = o : (h = sm(c, e), i = d, o = h);
        const y = h.get(u);
        if (y)
          return l.value = y.value, y.issues ? y.issues.length && l.issues.push(...bi(y.issues)) : (l.memo = !0, c.backEdges ?? (c.backEdges = /* @__PURE__ */ new WeakSet()), c.backEdges.add(y.value)), l;
        _s = h;
        const v = gs.length, _ = r(l, d);
        _s = void 0;
        const m = gs.length > v ? gs.pop() : void 0;
        return _ instanceof Promise ? _.then((p) => (m && (m.issues = p.issues.length ? bi(p.issues) : xr), p)) : (m && (m.issues = _.issues.length ? bi(_.issues) : xr), _);
      };
      e._zod.parse = a, e._zod.run === r && (e._zod.run = a);
    });
  }
};
function om() {
  return im;
}
function rm(e, t) {
  var s;
  const n = (s = e[Ki]) == null ? void 0 : s.backEdges;
  return n !== void 0 && Gl(t) && n.has(t);
}
const am = () => {
  const e = {
    string: { unit: "characters", verb: "to have" },
    file: { unit: "bytes", verb: "to have" },
    array: { unit: "items", verb: "to have" },
    set: { unit: "items", verb: "to have" },
    map: { unit: "entries", verb: "to have" }
  };
  function t(o) {
    return e[o] ?? null;
  }
  const n = {
    regex: "input",
    email: "email address",
    url: "URL",
    emoji: "emoji",
    uuid: "UUID",
    uuidv4: "UUIDv4",
    uuidv6: "UUIDv6",
    nanoid: "nanoid",
    guid: "GUID",
    cuid: "cuid",
    cuid2: "cuid2",
    ulid: "ULID",
    xid: "XID",
    ksuid: "KSUID",
    datetime: "ISO datetime",
    date: "ISO date",
    time: "ISO time",
    duration: "ISO duration",
    ipv4: "IPv4 address",
    ipv6: "IPv6 address",
    mac: "MAC address",
    cidrv4: "IPv4 range",
    cidrv6: "IPv6 range",
    base64: "base64-encoded string",
    base64url: "base64url-encoded string",
    json_string: "JSON string",
    e164: "E.164 number",
    currency_code: "currency code",
    credit_card: "credit card number",
    iban: "IBAN",
    jwt: "JWT",
    template_literal: "input"
  }, s = {
    // Compatibility: "nan" -> "NaN" for display
    nan: "NaN"
    // All other type names omitted - they fall back to raw values via ?? operator
  };
  function i(o, r) {
    return o === "number" && typeof r == "number" && !Number.isFinite(r) ? String(r) : s[o] ?? o;
  }
  return (o) => {
    switch (o.code) {
      case "invalid_type": {
        const r = i(o.expected), a = Mf(o.input), l = i(a, o.input);
        return `Invalid input: expected ${r}, received ${l}`;
      }
      case "invalid_value":
        return o.values.length === 1 ? `Invalid input: expected ${Ol(o.values[0])}` : `Invalid option: expected one of ${lr(o.values, "|")}`;
      case "too_big": {
        const r = o.exact ? "exactly " : o.inclusive ? "<=" : "<", a = t(o.origin);
        return a ? `Too big: expected ${o.origin ?? "value"} to have ${r}${o.maximum.toString()} ${a.unit ?? "elements"}` : `Too big: expected ${o.origin ?? "value"} to be ${r}${o.maximum.toString()}`;
      }
      case "too_small": {
        const r = o.exact ? "exactly " : o.inclusive ? ">=" : ">", a = t(o.origin);
        return a ? `Too small: expected ${o.origin} to have ${r}${o.minimum.toString()} ${a.unit}` : `Too small: expected ${o.origin} to be ${r}${o.minimum.toString()}`;
      }
      case "invalid_format": {
        const r = o;
        return r.format === "starts_with" ? `Invalid string: must start with "${r.prefix}"` : r.format === "ends_with" ? `Invalid string: must end with "${r.suffix}"` : r.format === "includes" ? `Invalid string: must include "${r.includes}"` : r.format === "regex" ? `Invalid string: must match pattern ${r.pattern}` : `Invalid ${n[r.format] ?? o.format}`;
      }
      case "not_multiple_of":
        return `Invalid number: must be a multiple of ${o.divisor}`;
      case "unrecognized_keys":
        return `Unrecognized key${o.keys.length > 1 ? "s" : ""}: ${lr(o.keys, ", ")}`;
      case "invalid_key":
        return `Invalid key in ${o.origin}`;
      case "invalid_union":
        return o.options && Array.isArray(o.options) && o.options.length > 0 ? `Invalid discriminator value. Expected ${o.options.map((a) => `'${a}'`).join(" | ")}` : o.inclusive === !1 ? "Invalid input: more than one option matched" : "Invalid input";
      case "invalid_element":
        return `Invalid value in ${o.origin}`;
      default:
        return "Invalid input";
    }
  };
};
function lm() {
  return {
    localeError: am()
  };
}
var Er;
class cm {
  constructor() {
    this._map = /* @__PURE__ */ new WeakMap(), this._idmap = /* @__PURE__ */ new Map();
  }
  add(t, ...n) {
    const s = n[0];
    return this._map.set(t, s), s && typeof s == "object" && "id" in s && this._idmap.set(s.id, t), this;
  }
  clear() {
    return this._map = /* @__PURE__ */ new WeakMap(), this._idmap = /* @__PURE__ */ new Map(), this;
  }
  remove(t) {
    const n = this._map.get(t);
    return n && typeof n == "object" && "id" in n && this._idmap.delete(n.id), this._map.delete(t), this;
  }
  get(t) {
    const n = t._zod.parent;
    if (n) {
      const s = { ...this.get(n) ?? {} };
      delete s.id;
      const i = { ...s, ...this._map.get(t) };
      return Object.keys(i).length ? i : void 0;
    }
    return this._map.get(t);
  }
  has(t) {
    return this._map.has(t);
  }
}
function um() {
  return new cm();
}
(Er = globalThis).__zod_globalRegistry ?? (Er.__zod_globalRegistry = um());
const Dn = globalThis.__zod_globalRegistry;
function Xl(e) {
  return e.checks && (e.checks = [...e.checks]), e;
}
// @__NO_SIDE_EFFECTS__
function dm(e, t) {
  return new e(Xl({ type: "string", ...G(t) }));
}
// @__NO_SIDE_EFFECTS__
function fm(e, t) {
  return new e({
    type: "string",
    format: "email",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function hm(e, t) {
  return new e({
    type: "string",
    format: "guid",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function pm(e, t) {
  return new e({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function mm(e, t) {
  return new e({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: !1,
    version: "v4",
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function _m(e, t) {
  return new e({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: !1,
    version: "v6",
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function gm(e, t) {
  return new e({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: !1,
    version: "v7",
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function ym(e, t) {
  return new e({
    type: "string",
    format: "url",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function vm(e, t) {
  return new e({
    type: "string",
    format: "emoji",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function bm(e, t) {
  return new e({
    type: "string",
    format: "nanoid",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function wm(e, t) {
  return new e({
    type: "string",
    format: "cuid",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function $m(e, t) {
  return new e({
    type: "string",
    format: "cuid2",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function km(e, t) {
  return new e({
    type: "string",
    format: "ulid",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Sm(e, t) {
  return new e({
    type: "string",
    format: "xid",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function xm(e, t) {
  return new e({
    type: "string",
    format: "ksuid",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Em(e, t) {
  return new e({
    type: "string",
    format: "ipv4",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Om(e, t) {
  return new e({
    type: "string",
    format: "ipv6",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Cm(e, t) {
  return new e({
    type: "string",
    format: "cidrv4",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Tm(e, t) {
  return new e({
    type: "string",
    format: "cidrv6",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Im(e, t) {
  return new e({
    type: "string",
    format: "base64",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Am(e, t) {
  return new e({
    type: "string",
    format: "base64url",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Pm(e, t) {
  return new e({
    type: "string",
    format: "e164",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function zm(e, t) {
  return new e({
    type: "string",
    format: "jwt",
    check: "string_format",
    abort: !1,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Mm(e, t) {
  return new e({
    type: "string",
    format: "datetime",
    check: "string_format",
    offset: !1,
    local: !1,
    precision: null,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function jm(e, t) {
  return new e({
    type: "string",
    format: "date",
    check: "string_format",
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Rm(e, t) {
  return new e({
    type: "string",
    format: "time",
    check: "string_format",
    precision: null,
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Dm(e, t) {
  return new e({
    type: "string",
    format: "duration",
    check: "string_format",
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Nm(e, t) {
  return new e(Xl({ type: "number", checks: [], ...G(t) }));
}
// @__NO_SIDE_EFFECTS__
function Zm(e, t) {
  return new e({
    type: "number",
    check: "number_format",
    abort: !1,
    format: "safeint",
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Fm(e, t) {
  return new e({
    type: "boolean",
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Lm(e) {
  return new e({
    type: "unknown"
  });
}
// @__NO_SIDE_EFFECTS__
function Um(e, t) {
  return new e({
    type: "never",
    ...G(t)
  });
}
// @__NO_SIDE_EFFECTS__
function Or(e, t) {
  return new Rl({
    check: "less_than",
    ...G(t),
    value: e,
    inclusive: !1
  });
}
// @__NO_SIDE_EFFECTS__
function wi(e, t) {
  return new Rl({
    check: "less_than",
    ...G(t),
    value: e,
    inclusive: !0
  });
}
// @__NO_SIDE_EFFECTS__
function Cr(e, t) {
  return new Dl({
    check: "greater_than",
    ...G(t),
    value: e,
    inclusive: !1
  });
}
// @__NO_SIDE_EFFECTS__
function $i(e, t) {
  return new Dl({
    check: "greater_than",
    ...G(t),
    value: e,
    inclusive: !0
  });
}
// @__NO_SIDE_EFFECTS__
function Tr(e, t) {
  return new Zh({
    check: "multiple_of",
    ...G(t),
    value: e
  });
}
// @__NO_SIDE_EFFECTS__
function Ql(e, t) {
  return new Lh({
    check: "max_length",
    ...G(t),
    maximum: e
  });
}
// @__NO_SIDE_EFFECTS__
function Ls(e, t) {
  return new Uh({
    check: "min_length",
    ...G(t),
    minimum: e
  });
}
// @__NO_SIDE_EFFECTS__
function ql(e, t) {
  return new Bh({
    check: "length_equals",
    ...G(t),
    length: e
  });
}
// @__NO_SIDE_EFFECTS__
function Bm(e, t) {
  return new Kh({
    check: "string_format",
    format: "regex",
    ...G(t),
    pattern: e
  });
}
// @__NO_SIDE_EFFECTS__
function Km(e) {
  return new Vh({
    check: "string_format",
    format: "lowercase",
    ...G(e)
  });
}
// @__NO_SIDE_EFFECTS__
function Vm(e) {
  return new Jh({
    check: "string_format",
    format: "uppercase",
    ...G(e)
  });
}
// @__NO_SIDE_EFFECTS__
function Jm(e, t) {
  return new Wh({
    check: "string_format",
    format: "includes",
    ...G(t),
    includes: e
  });
}
// @__NO_SIDE_EFFECTS__
function Wm(e, t) {
  return new Hh({
    check: "string_format",
    format: "starts_with",
    ...G(t),
    prefix: e
  });
}
// @__NO_SIDE_EFFECTS__
function Hm(e, t) {
  return new Gh({
    check: "string_format",
    format: "ends_with",
    ...G(t),
    suffix: e
  });
}
// @__NO_SIDE_EFFECTS__
function Cn(e) {
  return new Yh({
    check: "overwrite",
    tx: e
  });
}
// @__NO_SIDE_EFFECTS__
function Gm(e) {
  return /* @__PURE__ */ Cn((t) => t.normalize(e));
}
// @__NO_SIDE_EFFECTS__
function Ym() {
  return /* @__PURE__ */ Cn((e) => e.trim());
}
// @__NO_SIDE_EFFECTS__
function Xm() {
  return /* @__PURE__ */ Cn((e) => e.toLowerCase());
}
// @__NO_SIDE_EFFECTS__
function Qm() {
  return /* @__PURE__ */ Cn((e) => e.toUpperCase());
}
// @__NO_SIDE_EFFECTS__
function qm() {
  return /* @__PURE__ */ Cn((e) => wf(e));
}
// @__NO_SIDE_EFFECTS__
function e_(e, t, n) {
  return new e({
    type: "array",
    element: t,
    // get element() {
    //   return element;
    // },
    ...G(n)
  });
}
// @__NO_SIDE_EFFECTS__
function t_(e, t, n) {
  return new e({
    type: "custom",
    check: "custom",
    fn: t,
    ...G(n)
  });
}
// @__NO_SIDE_EFFECTS__
function n_(e, t) {
  const n = /* @__PURE__ */ s_((s) => (s.addIssue = (i) => {
    if (typeof i == "string")
      s.issues.push(ss(i, s.value, n._zod.def));
    else {
      const o = i;
      o.fatal && (o.continue = !1), o.code ?? (o.code = "custom"), "input" in o || (o.input = s.value), o.inst ?? (o.inst = n), o.continue ?? (o.continue = !n._zod.def.abort), s.issues.push(ss(o));
    }
  }, e(s.value, s)), t);
  return n;
}
// @__NO_SIDE_EFFECTS__
function s_(e, t) {
  const n = new Ye({
    check: "custom",
    ...G(t)
  });
  return n._zod.check = e, n;
}
function Hn(e, ...t) {
  for (const n of t)
    for (const s of Reflect.ownKeys(n))
      Object.prototype.propertyIsEnumerable.call(n, s) && hn(e, s, n[s]);
  return e;
}
function ec(e) {
  let t = (e == null ? void 0 : e.target) ?? "draft-2020-12";
  return t === "draft-4" && (t = "draft-04"), t === "draft-7" && (t = "draft-07"), {
    processors: e.processors ?? {},
    metadataRegistry: (e == null ? void 0 : e.metadata) ?? Dn,
    target: t,
    unrepresentable: (e == null ? void 0 : e.unrepresentable) ?? "throw",
    override: (e == null ? void 0 : e.override) ?? (() => {
    }),
    io: (e == null ? void 0 : e.io) ?? "output",
    counter: 0,
    seen: /* @__PURE__ */ new Map(),
    sharedDefsExtractedFor: void 0,
    sharedEmitDoneFor: void 0,
    cycles: (e == null ? void 0 : e.cycles) ?? "ref",
    reused: (e == null ? void 0 : e.reused) ?? "inline",
    intersections: [],
    deferred: [],
    external: (e == null ? void 0 : e.external) ?? void 0
  };
}
function Tn(e, t, n, s, i) {
  const o = typeof t.unrepresentable == "function" ? t.unrepresentable({ zodSchema: e, path: s.path, message: i }) : t.unrepresentable;
  if (o === "any")
    return !1;
  if (o === void 0 || o === "throw")
    throw new Error(i);
  return Object.assign(n, o), !0;
}
function Fe(e, t, n = { path: [], schemaPath: [] }) {
  var u, c;
  var s;
  const i = e._zod.def, o = t.seen.get(e);
  if (o)
    return o.count++, n.schemaPath.includes(e) && (o.cycle = n.path), o.schema;
  const r = { schema: {}, count: 1, cycle: void 0, path: n.path };
  t.seen.set(e, r), t.sharedDefsExtractedFor = void 0, t.sharedEmitDoneFor = void 0;
  const a = (c = (u = e._zod).toJSONSchema) == null ? void 0 : c.call(u);
  if (a)
    r.schema = a;
  else {
    const h = {
      ...n,
      schemaPath: [...n.schemaPath, e],
      path: n.path
    };
    if (e._zod.processJSONSchema)
      e._zod.processJSONSchema(t, r.schema, h);
    else {
      const v = r.schema, _ = t.processors[i.type];
      if (!_)
        throw new Error(`[toJSONSchema]: Non-representable type encountered: ${i.type}`);
      _(e, t, v, h);
    }
    const y = e._zod.parent;
    y && (r.ref || (r.ref = y), Fe(y, t, h), t.seen.get(y).isParent = !0);
  }
  const l = t.metadataRegistry.get(e);
  return l && Hn(r.schema, l), t.io === "input" && Be(e) && (delete r.schema.examples, delete r.schema.default), t.io === "input" && "_prefault" in r.schema && ((s = r.schema).default ?? (s.default = r.schema._prefault)), delete r.schema._prefault, t.seen.get(e).schema;
}
function Ir(e) {
  return e.replace(/~/g, "~0").replace(/\//g, "~1");
}
function tc(e, t) {
  var r, a, l, d;
  const n = e.seen.get(t);
  if (!n)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
  if (e.external && e.sharedDefsExtractedFor === e.external)
    return;
  const s = /* @__PURE__ */ new Map();
  for (const u of e.seen.entries()) {
    const c = (r = e.metadataRegistry.get(u[0])) == null ? void 0 : r.id;
    if (c) {
      const h = s.get(c);
      if (h && h !== u[0])
        throw new Error(`Duplicate schema id "${c}" detected during JSON Schema conversion. Two different schemas cannot share the same id when converted together.`);
      s.set(c, u[0]);
    }
  }
  const i = (u) => {
    var _;
    const c = e.target === "draft-2020-12" ? "$defs" : "definitions";
    if (e.external) {
      const m = (_ = e.external.registry.get(u[0])) == null ? void 0 : _.id, p = e.external.uri ?? ((x) => x);
      if (m)
        return { ref: p(m) };
      const f = u[1].defId ?? u[1].schema.id ?? `schema${e.counter++}`;
      return u[1].defId = f, { defId: f, ref: `${p("__shared")}#/${c}/${Ir(f)}` };
    }
    const h = "#", y = `${h}/${c}/`;
    if (u[1] === n && !u[1].schema.id)
      return { ref: h };
    const v = u[1].schema.id ?? `__schema${e.counter++}`;
    return { defId: v, ref: y + Ir(v) };
  }, o = (u) => {
    if (u[1].schema.$ref)
      return;
    const c = u[1], { ref: h, defId: y } = i(u);
    c.def = { ...c.schema }, y && (c.defId = y);
    const v = c.schema;
    for (const _ in v)
      delete v[_];
    v.$ref = h;
  };
  if (e.cycles === "throw")
    for (const u of e.seen.entries()) {
      const c = u[1];
      if (c.cycle)
        throw new Error(`Cycle detected: #/${(a = c.cycle) == null ? void 0 : a.join("/")}/<root>

Set the \`cycles\` parameter to \`"ref"\` to resolve cyclical schemas with defs.`);
    }
  for (const u of e.seen.entries()) {
    const c = u[1];
    if (t === u[0]) {
      o(u);
      continue;
    }
    if (e.external) {
      const y = (l = e.external.registry.get(u[0])) == null ? void 0 : l.id;
      if (t !== u[0] && y) {
        o(u);
        continue;
      }
    }
    if ((d = e.metadataRegistry.get(u[0])) == null ? void 0 : d.id) {
      o(u);
      continue;
    }
    if (c.cycle) {
      o(u);
      continue;
    }
    c.count > 1 && e.reused === "ref" && o(u);
  }
  e.external && (e.sharedDefsExtractedFor = e.external);
}
function nc(e) {
  const t = e.anyOf;
  if (!Array.isArray(t) || t.length === 0 || e.type !== void 0)
    return;
  const n = [];
  for (const s of t) {
    if (!s || typeof s != "object")
      return;
    nc(s);
    const i = Object.keys(s);
    if (i.length !== 1 || i[0] !== "type")
      return;
    const o = s.type;
    for (const r of Array.isArray(o) ? o : [o]) {
      if (typeof r != "string")
        return;
      n.includes(r) || n.push(r);
    }
  }
  delete e.anyOf, e.type = n.length === 1 ? n[0] : n;
}
const sc = /* @__PURE__ */ new Set(["type", "properties", "required", "additionalProperties"]), Ar = ["oneOf", "anyOf"];
function Pr(e) {
  const t = e.additionalProperties;
  return t === void 0 || t === !1 || typeof t != "object" || t === null ? null : Object.keys(t).length ? t : null;
}
function Vi(e) {
  var o;
  const t = [];
  for (const r of e) {
    if (typeof r != "object" || r.type !== "object")
      return null;
    for (const a in r)
      if (!sc.has(a))
        return null;
    t.push(r);
  }
  const n = {}, s = /* @__PURE__ */ new Set();
  for (const r of t) {
    for (const a in r.properties) {
      if (Object.prototype.hasOwnProperty.call(n, a))
        continue;
      const l = [];
      for (const u of t) {
        const c = ((o = u.properties) == null ? void 0 : o[a]) ?? Pr(u);
        c != null && (l.some((h) => JSON.stringify(h) === JSON.stringify(c)) || l.push(c));
      }
      const d = l.length === 1 ? l[0] : Vi(l) ?? { allOf: l };
      hn(n, a, d);
    }
    for (const a of r.required ?? [])
      s.add(a);
  }
  const i = { type: "object", properties: n };
  if (s.size && (i.required = [...s]), t.every((r) => r.additionalProperties === !1))
    i.additionalProperties = !1;
  else {
    const r = [];
    for (const a of t) {
      const l = Pr(a);
      l && !r.some((d) => JSON.stringify(d) === JSON.stringify(l)) && r.push(l);
    }
    r.length === 1 ? i.additionalProperties = r[0] : r.length > 1 && (i.additionalProperties = { allOf: r });
  }
  return i;
}
function i_(e) {
  const t = e.allOf;
  if (!Array.isArray(t) || t.length < 2)
    return;
  for (const i of sc)
    if (i in e)
      return;
  const n = t.filter((i) => Ar.some((o) => Array.isArray(i[o])));
  let s = null;
  if (!n.length)
    s = Vi(t);
  else {
    const i = n[0], o = Ar.find((l) => Array.isArray(i[l]));
    if (Object.keys(i).length !== 1)
      return;
    const r = t.filter((l) => l !== i), a = i[o].map((l) => Vi([...r, l]));
    if (a.some((l) => !l))
      return;
    s = { [o]: a };
  }
  s && (delete e.allOf, Hn(e, s));
}
function ic(e, t) {
  var a, l, d, u;
  const n = e.seen.get(t);
  if (!n)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
  const s = (c) => {
    const h = e.seen.get(c);
    if (h.ref === null)
      return;
    const y = h.def ?? h.schema, v = { ...y }, _ = h.ref;
    if (h.ref = null, _) {
      s(_);
      const p = e.seen.get(_), f = p.schema;
      if (f.$ref && (e.target === "draft-07" || e.target === "draft-04" || e.target === "openapi-3.0") ? (y.allOf = y.allOf ?? [], y.allOf.push(f)) : Hn(y, f), Hn(y, v), c._zod.parent === _)
        for (const F in y)
          F === "$ref" || F === "allOf" || F in v || delete y[F];
      if (f.$ref && p.def)
        for (const F in y)
          F === "$ref" || F === "allOf" || F in p.def && JSON.stringify(y[F]) === JSON.stringify(p.def[F]) && delete y[F];
    }
    const m = c._zod.parent;
    if (m && m !== _) {
      s(m);
      const p = e.seen.get(m);
      if (p != null && p.schema.$ref && (y.$ref = p.schema.$ref, p.def))
        for (const f in y)
          f === "$ref" || f === "allOf" || f in p.def && JSON.stringify(y[f]) === JSON.stringify(p.def[f]) && delete y[f];
    }
    e.override({
      zodSchema: c,
      jsonSchema: y,
      path: h.path ?? []
    });
  };
  if (!e.external || e.sharedEmitDoneFor !== e.external) {
    for (const c of [...e.seen.entries()].reverse())
      s(c[0]);
    if (e.target !== "openapi-3.0")
      for (const c of e.seen.entries())
        nc(c[1].def ?? c[1].schema);
    for (const c of e.deferred)
      c();
    if (e.intersections.length) {
      const c = /* @__PURE__ */ new Map();
      for (const h of e.seen.values())
        for (const y of [h.schema, h.def]) {
          const v = y == null ? void 0 : y.allOf;
          if (!Array.isArray(v))
            continue;
          const _ = c.get(v);
          _ ? _.push(y) : c.set(v, [y]);
        }
      for (const h of e.intersections)
        for (const y of c.get(h) ?? [])
          i_(y);
    }
  }
  const i = {};
  if (e.target === "draft-2020-12" ? i.$schema = "https://json-schema.org/draft/2020-12/schema" : e.target === "draft-07" ? i.$schema = "http://json-schema.org/draft-07/schema#" : e.target === "draft-04" ? i.$schema = "http://json-schema.org/draft-04/schema#" : e.target, (a = e.external) != null && a.uri) {
    const c = (l = e.external.registry.get(t)) == null ? void 0 : l.id;
    if (!c)
      throw new Error("Schema is missing an `id` property");
    i.$id = e.external.uri(c);
  }
  Hn(i, n.defId ? n.schema : n.def ?? n.schema);
  const o = (d = e.metadataRegistry.get(t)) == null ? void 0 : d.id;
  o !== void 0 && i.id === o && delete i.id;
  const r = ((u = e.external) == null ? void 0 : u.defs) ?? {};
  if (!e.external || e.sharedEmitDoneFor !== e.external)
    for (const c of e.seen.entries()) {
      const h = c[1];
      h.def && h.defId && (h.def.id === h.defId && delete h.def.id, hn(r, h.defId, h.def));
    }
  e.external && (e.sharedEmitDoneFor = e.external), e.external || Object.keys(r).length > 0 && (e.target === "draft-2020-12" ? i.$defs = r : i.definitions = r);
  try {
    const c = JSON.parse(JSON.stringify(i));
    return Object.defineProperty(c, "~standard", {
      value: {
        ...t["~standard"],
        jsonSchema: {
          input: Us(t, "input", e.processors),
          output: Us(t, "output", e.processors)
        }
      },
      enumerable: !1,
      writable: !1
    }), c;
  } catch {
    throw new Error("Error converting schema to JSON.");
  }
}
function Be(e, t) {
  const n = t ?? { seen: /* @__PURE__ */ new Set() };
  if (n.seen.has(e))
    return !1;
  n.seen.add(e);
  const s = e._zod.def;
  if (s.type === "transform")
    return !0;
  if (s.type === "array")
    return Be(s.element, n);
  if (s.type === "set")
    return Be(s.valueType, n);
  if (s.type === "lazy")
    return Be(s.getter(), n);
  if (s.type === "promise" || s.type === "optional" || s.type === "nonoptional" || s.type === "nullable" || s.type === "readonly" || s.type === "default" || s.type === "prefault" || s.type === "catch")
    return Be(s.innerType, n);
  if (s.type === "intersection")
    return Be(s.left, n) || Be(s.right, n);
  if (s.type === "record" || s.type === "map")
    return Be(s.keyType, n) || Be(s.valueType, n);
  if (s.type === "pipe")
    return e._zod.traits.has("$ZodCodec") ? !0 : Be(s.in, n) || Be(s.out, n);
  if (s.type === "object") {
    for (const i in s.shape)
      if (Be(s.shape[i], n))
        return !0;
    return !1;
  }
  if (s.type === "union") {
    for (const i of s.options)
      if (Be(i, n))
        return !0;
    return !1;
  }
  if (s.type === "tuple") {
    for (const i of s.items)
      if (Be(i, n))
        return !0;
    return !!(s.rest && Be(s.rest, n));
  }
  return !1;
}
const o_ = (e, t = {}) => (n) => {
  const s = ec({ ...n, processors: t });
  return Fe(e, s), tc(s, e), ic(s, e);
}, Us = (e, t, n = {}) => (s) => {
  const { libraryOptions: i, target: o } = s ?? {}, r = ec({ ...i ?? {}, target: o, io: t, processors: n });
  return Fe(e, r), tc(r, e), ic(r, e);
}, kn = (e, t, n) => {
  (e[t] === void 0 || n > e[t]) && (e[t] = n);
}, Sn = (e, t, n) => {
  (e[t] === void 0 || n < e[t]) && (e[t] = n);
}, zr = (e, t) => {
  kn(e, "minimum", t), Sn(e, "maximum", t);
}, oc = (e, t) => {
  e.multipleOf ?? (e.multipleOf = []), e.multipleOf.includes(t) || e.multipleOf.push(t);
}, rc = (e, t) => {
  e.patterns ?? (e.patterns = /* @__PURE__ */ new Set()), e.patterns.add(t);
}, ac = (e, t) => {
  e.mime = e.mime ? e.mime.filter((n) => t.includes(n)) : [...t];
}, lc = (e, t) => {
  e.format = t, t.includes("int") && (e.isInt = !0);
}, Mr = (e, t) => kn(e, "minimum", t.minimum), jr = (e, t) => Sn(e, "maximum", t.maximum), Rr = (e) => (t, n) => {
  lc(t, n.format);
  const [s, i] = e[n.format];
  kn(t, "minimum", s), Sn(t, "maximum", i);
}, ki = {
  greater_than: (e, t) => kn(e, t.inclusive ? "minimum" : "exclusiveMinimum", t.value),
  less_than: (e, t) => Sn(e, t.inclusive ? "maximum" : "exclusiveMaximum", t.value),
  multiple_of: (e, t) => oc(e, t.value),
  number_format: Rr(Cl),
  bigint_format: Rr(xf),
  min_length: Mr,
  max_length: jr,
  length_equals: (e, t) => zr(e, t.length),
  min_size: Mr,
  max_size: jr,
  size_equals: (e, t) => zr(e, t.size),
  string_format: (e, t) => {
    lc(e, t.format), t.pattern && rc(e, t.pattern), (t.format === "base64" || t.format === "base64url") && (e.contentEncoding = t.format), (t.local || t.precision === -1) && (e.laxFormat = !0);
  },
  mime_type: (e, t) => ac(e, t.mime)
};
function St(e) {
  var o;
  const t = {}, n = e._zod.def, s = e._zod.traits.has("$ZodCheck") ? [e, ...n.checks ?? []] : n.checks ?? [];
  for (const r of s)
    (o = ki[r._zod.def.check]) == null || o.call(ki, t, r._zod.def);
  const i = e._zod.bag;
  i.minimum !== void 0 && kn(t, "minimum", i.minimum), i.exclusiveMinimum !== void 0 && kn(t, "exclusiveMinimum", i.exclusiveMinimum), i.maximum !== void 0 && Sn(t, "maximum", i.maximum), i.exclusiveMaximum !== void 0 && Sn(t, "exclusiveMaximum", i.exclusiveMaximum), i.multipleOf !== void 0 && oc(t, i.multipleOf), i.format !== void 0 && (t.format ?? (t.format = i.format), i.format.includes("int") && (t.isInt = !0)), i.mime && ac(t, i.mime);
  for (const r of i.patterns ?? [])
    rc(t, r);
  return t;
}
const r_ = {
  guid: "uuid",
  url: "uri",
  datetime: "date-time",
  json_string: "json-string",
  regex: ""
  // do not set
}, a_ = /* @__PURE__ */ new Map([
  [Kl, Eh],
  [wo, Oh]
]), l_ = (e) => a_.get(e) ?? e, c_ = (e, t, n, s) => {
  const i = n;
  i.type = "string";
  const { minimum: o, maximum: r, format: a, patterns: l, contentEncoding: d, laxFormat: u } = St(e);
  if (typeof o == "number" && (i.minLength = o), typeof r == "number" && (i.maxLength = r), a && (i.format = r_[a] ?? a, i.format === "" && delete i.format, (a === "time" || u) && delete i.format), d && (i.contentEncoding = d), l && l.size > 0) {
    const c = [...l].map(l_);
    c.length === 1 ? i.pattern = c[0].source : c.length > 1 && (i.allOf = [
      ...c.map((h) => ({
        ...t.target === "draft-07" || t.target === "draft-04" || t.target === "openapi-3.0" ? { type: "string" } : {},
        pattern: h.source
      }))
    ]);
  }
}, u_ = (e, t, n, s) => {
  const i = n, { minimum: o, maximum: r, multipleOf: a, exclusiveMaximum: l, exclusiveMinimum: d, isInt: u } = St(e);
  i.type = u ? "integer" : "number";
  const c = typeof d == "number" && d >= (o ?? Number.NEGATIVE_INFINITY), h = typeof l == "number" && l <= (r ?? Number.POSITIVE_INFINITY), y = t.target === "draft-04" || t.target === "openapi-3.0";
  if (c ? y ? (i.minimum = d, i.exclusiveMinimum = !0) : i.exclusiveMinimum = d : typeof o == "number" && (i.minimum = o), h ? y ? (i.maximum = l, i.exclusiveMaximum = !0) : i.exclusiveMaximum = l : typeof r == "number" && (i.maximum = r), a) {
    const v = /* @__PURE__ */ new Set();
    for (const p of a)
      Number.isFinite(p) && p !== 0 ? v.add(Math.abs(p)) : Tn(e, t, i, s, `A multipleOf divisor of ${p} cannot be represented in JSON Schema`);
    const [_, ...m] = v;
    _ !== void 0 && (i.multipleOf = _), m.length && (i.allOf = [...i.allOf ?? [], ...m.map((p) => ({ multipleOf: p }))]);
  }
}, d_ = (e, t, n, s) => {
  n.type = "boolean";
}, f_ = (e, t, n, s) => {
  n.not = {};
}, h_ = (e, t, n, s) => {
}, p_ = (e, t, n, s) => {
  const i = e._zod.def, o = Zi(i.entries);
  if (o.length === 0) {
    n.not = {};
    return;
  }
  o.every((r) => typeof r == "number") && (n.type = "number"), o.every((r) => typeof r == "string") && (n.type = "string"), n.enum = o;
}, m_ = (e, t, n, s) => {
  Tn(e, t, n, s, "Custom types cannot be represented in JSON Schema");
}, __ = (e, t, n, s) => {
  Tn(e, t, n, s, "Transforms cannot be represented in JSON Schema");
}, g_ = (e, t, n, s) => {
  const i = n, o = e._zod.def, { minimum: r, maximum: a } = St(e);
  typeof r == "number" && (i.minItems = r), typeof a == "number" && (i.maxItems = a), i.type = "array", i.items = Fe(o.element, t, {
    ...s,
    path: [...s.path, "items"]
  });
};
function Ji(e) {
  const t = e._zod.def;
  return t.type === "pipe" && t.in._zod.traits.has("$ZodTransform") ? Ji(t.out) : t.type === "catch" ? Ji(t.innerType) : e._zod.optin;
}
const y_ = (e, t, n, s) => {
  var d;
  const i = n, o = e._zod.def, r = o.shape;
  if (Object.getOwnPropertySymbols(r).length && Tn(e, t, i, s, "Symbol keys cannot be represented in JSON Schema"))
    return;
  i.type = "object", i.properties = {};
  for (const u in r)
    hn(i.properties, u, Fe(r[u], t, {
      ...s,
      path: [...s.path, "properties", u]
    }));
  const l = [];
  for (const u of Object.keys(r)) {
    const c = o.shape[u];
    (t.io === "input" ? Ji(c) === void 0 : c._zod.optout === void 0) && l.push(u);
  }
  l.length > 0 && (i.required = l), ((d = o.catchall) == null ? void 0 : d._zod.def.type) === "never" ? i.additionalProperties = !1 : o.catchall ? o.catchall && (i.additionalProperties = Fe(o.catchall, t, {
    ...s,
    path: [...s.path, "additionalProperties"]
  })) : t.io === "output" && (i.additionalProperties = !1);
}, v_ = (e, t, n, s) => {
  const i = e._zod.def, o = i.inclusive === !1, r = i.options.map((a, l) => Fe(a, t, {
    ...s,
    path: [...s.path, o ? "oneOf" : "anyOf", l]
  }));
  o ? n.oneOf = r : n.anyOf = r;
}, b_ = (e, t, n, s) => {
  const i = e._zod.def, o = Fe(i.left, t, {
    ...s,
    path: [...s.path, "allOf", 0]
  }), r = Fe(i.right, t, {
    ...s,
    path: [...s.path, "allOf", 1]
  }), a = (d) => "allOf" in d && Object.keys(d).length === 1, l = [
    ...a(o) ? o.allOf : [o],
    ...a(r) ? r.allOf : [r]
  ];
  n.allOf = l, t.intersections.push(l);
}, w_ = (e, t, n, s) => {
  const i = e._zod.def, o = Fe(i.innerType, t, s), r = t.seen.get(e);
  t.target === "openapi-3.0" ? (r.ref = i.innerType, n.nullable = !0) : n.anyOf = [o, { type: "null" }];
}, $_ = (e, t, n, s) => {
  const i = e._zod.def;
  Fe(i.innerType, t, s);
  const o = t.seen.get(e);
  o.ref = i.innerType;
}, $o = Symbol();
function cc(e, t, n, s, i) {
  let o = !1;
  const r = JSON.stringify(e, (a, l) => typeof l != "bigint" ? l : (o = !0, null));
  return o ? (Tn(t, n, s, i, "BigInt defaults cannot be represented in JSON Schema"), $o) : JSON.parse(r);
}
const k_ = (e, t, n, s) => {
  const i = e._zod.def;
  Fe(i.innerType, t, s);
  const o = t.seen.get(e);
  o.ref = i.innerType;
  const r = cc(i.defaultValue, e, t, n, s);
  r !== $o && (n.default = r);
}, S_ = (e, t, n, s) => {
  const i = e._zod.def;
  Fe(i.innerType, t, s);
  const o = t.seen.get(e);
  if (o.ref = i.innerType, t.io !== "input")
    return;
  const r = cc(i.defaultValue, e, t, n, s);
  r !== $o && (n._prefault = r);
}, x_ = (e, t, n, s) => {
  const i = e._zod.def;
  Fe(i.innerType, t, s);
  const o = t.seen.get(e);
  o.ref = i.innerType;
  let r;
  try {
    r = i.catchValue(void 0);
  } catch {
    Tn(e, t, n, s, "Dynamic catch values are not supported in JSON Schema");
    return;
  }
  n.default = r;
}, E_ = (e, t, n, s) => {
  const i = e._zod.def, o = i.in._zod.traits.has("$ZodTransform"), r = t.io === "input" ? o ? i.out : i.in : i.out;
  Fe(r, t, s);
  const a = t.seen.get(e);
  a.ref = r;
}, O_ = (e, t, n, s) => {
  const i = e._zod.def;
  Fe(i.innerType, t, s);
  const o = t.seen.get(e);
  o.ref = i.innerType, n.readOnly = !0;
}, uc = (e, t, n, s) => {
  const i = e._zod.def;
  Fe(i.innerType, t, s);
  const o = t.seen.get(e);
  o.ref = i.innerType;
}, Dr = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
function ys(e, t, n) {
  Object.defineProperty(e, t, {
    configurable: !0,
    enumerable: !1,
    get() {
      const s = n(this);
      return Object.defineProperty(this, t, { value: s, configurable: !0, writable: !0 }), s;
    },
    set(s) {
      Object.defineProperty(this, t, { value: s, configurable: !0, writable: !0 });
    }
  });
}
const C_ = (e, t) => {
  Wf.init(e, t), e.name = "ZodError";
  const n = Object.getPrototypeOf(e);
  Dr.has(n) || (Dr.add(n), ys(n, "format", (s) => (i) => Yf(s, i)), ys(n, "flatten", (s) => (i) => Gf(s, i)), ys(n, "addIssue", (s) => (i) => {
    s.issues.push(i), s.message = JSON.stringify(s.issues, Fi, 2);
  }), ys(n, "addIssues", (s) => (i) => {
    s.issues.push(...i), s.message = JSON.stringify(s.issues, Fi, 2);
  }), Object.defineProperty(n, "isEmpty", {
    configurable: !0,
    enumerable: !1,
    get() {
      return this.issues.length === 0;
    }
  }));
}, at = /* @__PURE__ */ I("ZodError", C_, void 0, {
  Parent: Error
}), T_ = /* @__PURE__ */ mo(at), I_ = /* @__PURE__ */ _o(at), A_ = /* @__PURE__ */ go(at), P_ = /* @__PURE__ */ yo(at), z_ = /* @__PURE__ */ nh(at), M_ = /* @__PURE__ */ sh(at), j_ = /* @__PURE__ */ ih(at), R_ = /* @__PURE__ */ oh(at), D_ = /* @__PURE__ */ rh(at), N_ = /* @__PURE__ */ ah(at), Z_ = /* @__PURE__ */ lh(at), F_ = /* @__PURE__ */ ch(at);
function L_() {
  It.localeError || Xt(lm());
}
function ko() {
  It.memoizer || Xt({ memoizer: om() });
}
const Ce = /* @__PURE__ */ I("ZodType", (e, t) => (L_(), Oe.init(e, t), e.def = t, e.type = t.type, e), {
  check(...e) {
    const t = this.def;
    return this.clone(qe(t, {
      checks: [
        ...t.checks ?? [],
        ...e.map((n) => typeof n == "function" ? { _zod: { check: n, def: { check: "custom" }, onattach: [] } } : n)
      ]
    }), { parent: !0 });
  },
  with(...e) {
    return this.check(...e);
  },
  clone(e, t) {
    return Yt(this, e, t);
  },
  brand() {
    return this;
  },
  register(e, t) {
    return e.add(this, t), this;
  },
  refine(e, t) {
    return this.check(Dg(e, t));
  },
  superRefine(e, t) {
    return this.check(Ng(e, t));
  },
  overwrite(e) {
    return this.check(/* @__PURE__ */ Cn(e));
  },
  optional() {
    return Fr(this);
  },
  exactOptional() {
    return Sg(this);
  },
  nullable() {
    return Lr(this);
  },
  nullish() {
    return Fr(Lr(this));
  },
  nonoptional(e) {
    return Ig(this, e);
  },
  array() {
    return J(this);
  },
  or(e) {
    return vg([this, e]);
  },
  and(e) {
    return wg(this, e);
  },
  transform(e) {
    return Ur(this, kg(e));
  },
  default(e) {
    return Og(this, e);
  },
  prefault(e) {
    return Tg(this, e);
  },
  catch(e) {
    return Pg(this, e);
  },
  pipe(e) {
    return Ur(this, e);
  },
  readonly() {
    return jg(this);
  },
  describe(e) {
    const t = this.clone();
    return Dn.add(t, { description: e }), t;
  },
  meta(...e) {
    if (e.length === 0)
      return Dn.get(this);
    const t = this.clone();
    return Dn.add(t, e[0]), t;
  },
  isOptional() {
    return this.safeParse(void 0).success;
  },
  isNullable() {
    return this.safeParse(null).success;
  },
  apply(e, ...t) {
    return t.length === 0 ? e(this) : e(this, ...t);
  },
  // Overrides core's `~standard` to add `jsonSchema`. Must stay a prototype entry: redefining it per instance demotes instances to dictionary mode.
  get "~standard"() {
    return Al(this, "~standard", {
      ...Zl(this),
      jsonSchema: {
        input: Us(this, "input"),
        output: Us(this, "output")
      }
    });
  },
  set "~standard"(e) {
    Ht(this, "~standard", e);
  },
  parse: function e(t, n) {
    return T_(this, t, n, { callee: e });
  },
  parseAsync: async function e(t, n) {
    return await I_(this, t, n, { callee: e });
  },
  safeParse(e, t) {
    return A_(this, e, t);
  },
  async safeParseAsync(e, t) {
    return P_(this, e, t);
  },
  // `spa` is an alias: same function object as `safeParseAsync`, as before.
  get spa() {
    return this == null ? void 0 : this.safeParseAsync;
  },
  set spa(e) {
    Ht(this, "spa", e);
  },
  validate(e, t) {
    return qf(this, e, t);
  },
  validateAsync(e, t) {
    return th(this, e, t);
  },
  encode: function e(t, n) {
    return z_(this, t, n, { callee: e });
  },
  decode: function e(t, n) {
    return M_(this, t, n, { callee: e });
  },
  encodeAsync: async function e(t, n) {
    return await j_(this, t, n, { callee: e });
  },
  decodeAsync: async function e(t, n) {
    return await R_(this, t, n, { callee: e });
  },
  safeEncode(e, t) {
    return D_(this, e, t);
  },
  safeDecode(e, t) {
    return N_(this, e, t);
  },
  async safeEncodeAsync(e, t) {
    return Z_(this, e, t);
  },
  async safeDecodeAsync(e, t) {
    return F_(this, e, t);
  },
  toJSONSchema(e) {
    return o_(this, {})(e);
  },
  // Reads through to the registry on every access, so it must not cache.
  get description() {
    var e;
    return (e = Dn.get(this)) == null ? void 0 : e.description;
  },
  // No setter: `schema._def = x` throws, as it did when `_def` was a non-writable own property.
  get _def() {
    return this._zod.def;
  }
}), dc = /* @__PURE__ */ I(
  "_ZodString",
  (e, t) => {
    bo.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => c_(e, n, s);
  },
  /* @__PURE__ */ Pl({
    format: (e) => St(e).format ?? null,
    minLength: (e) => St(e).minimum ?? null,
    maxLength: (e) => St(e).maximum ?? null
  }, {
    regex(...e) {
      return this.check(/* @__PURE__ */ Bm(...e));
    },
    includes(...e) {
      return this.check(/* @__PURE__ */ Jm(...e));
    },
    startsWith(...e) {
      return this.check(/* @__PURE__ */ Wm(...e));
    },
    endsWith(...e) {
      return this.check(/* @__PURE__ */ Hm(...e));
    },
    min(...e) {
      return this.check(/* @__PURE__ */ Ls(...e));
    },
    max(...e) {
      return this.check(/* @__PURE__ */ Ql(...e));
    },
    length(...e) {
      return this.check(/* @__PURE__ */ ql(...e));
    },
    nonempty(...e) {
      return this.check(/* @__PURE__ */ Ls(1, ...e));
    },
    lowercase(e) {
      return this.check(/* @__PURE__ */ Km(e));
    },
    uppercase(e) {
      return this.check(/* @__PURE__ */ Vm(e));
    },
    trim() {
      return this.check(/* @__PURE__ */ Ym());
    },
    normalize(...e) {
      return this.check(/* @__PURE__ */ Gm(...e));
    },
    toLowerCase() {
      return this.check(/* @__PURE__ */ Xm());
    },
    toUpperCase() {
      return this.check(/* @__PURE__ */ Qm());
    },
    slugify() {
      return this.check(/* @__PURE__ */ qm());
    }
  })
), U_ = /* @__PURE__ */ I("ZodString", (e, t) => {
  bo.init(e, t), dc.init(e, t);
}, {
  email(e) {
    return this.check(/* @__PURE__ */ fm(W_, e));
  },
  url(e) {
    return this.check(/* @__PURE__ */ ym(G_, e));
  },
  jwt(e) {
    return this.check(/* @__PURE__ */ zm(ug, e));
  },
  emoji(e) {
    return this.check(/* @__PURE__ */ vm(Y_, e));
  },
  guid(e) {
    return this.check(/* @__PURE__ */ hm(H_, e));
  },
  uuid(e) {
    return this.check(/* @__PURE__ */ pm(vs, e));
  },
  uuidv4(e) {
    return this.check(/* @__PURE__ */ mm(vs, e));
  },
  uuidv6(e) {
    return this.check(/* @__PURE__ */ _m(vs, e));
  },
  uuidv7(e) {
    return this.check(/* @__PURE__ */ gm(vs, e));
  },
  nanoid(e) {
    return this.check(/* @__PURE__ */ bm(X_, e));
  },
  cuid(e) {
    return this.check(/* @__PURE__ */ wm(Q_, e));
  },
  cuid2(e) {
    return this.check(/* @__PURE__ */ $m(q_, e));
  },
  ulid(e) {
    return this.check(/* @__PURE__ */ km(eg, e));
  },
  base64(e) {
    return this.check(/* @__PURE__ */ Im(ag, e));
  },
  base64url(e) {
    return this.check(/* @__PURE__ */ Am(lg, e));
  },
  xid(e) {
    return this.check(/* @__PURE__ */ Sm(tg, e));
  },
  ksuid(e) {
    return this.check(/* @__PURE__ */ xm(ng, e));
  },
  ipv4(e) {
    return this.check(/* @__PURE__ */ Em(sg, e));
  },
  ipv6(e) {
    return this.check(/* @__PURE__ */ Om(ig, e));
  },
  cidrv4(e) {
    return this.check(/* @__PURE__ */ Cm(og, e));
  },
  cidrv6(e) {
    return this.check(/* @__PURE__ */ Tm(rg, e));
  },
  e164(e) {
    return this.check(/* @__PURE__ */ Pm(cg, e));
  },
  datetime(e) {
    return this.check(/* @__PURE__ */ Mm(B_, e));
  },
  date(e) {
    return this.check(/* @__PURE__ */ jm(K_, e));
  },
  time(e) {
    return this.check(/* @__PURE__ */ Rm(V_, e));
  },
  duration(e) {
    return this.check(/* @__PURE__ */ Dm(J_, e));
  }
});
function b(e) {
  return /* @__PURE__ */ dm(U_, e);
}
const ke = /* @__PURE__ */ I("ZodStringFormat", (e, t) => {
  be.init(e, t), dc.init(e, t);
}), B_ = /* @__PURE__ */ I("ZodISODateTime", (e, t) => {
  _p.init(e, t), ke.init(e, t);
}), K_ = /* @__PURE__ */ I("ZodISODate", (e, t) => {
  gp.init(e, t), ke.init(e, t);
}), V_ = /* @__PURE__ */ I("ZodISOTime", (e, t) => {
  yp.init(e, t), ke.init(e, t);
}), J_ = /* @__PURE__ */ I("ZodISODuration", (e, t) => {
  vp.init(e, t), ke.init(e, t);
}), W_ = /* @__PURE__ */ I("ZodEmail", (e, t) => {
  np.init(e, t), ke.init(e, t);
}), H_ = /* @__PURE__ */ I("ZodGUID", (e, t) => {
  ep.init(e, t), ke.init(e, t);
}), vs = /* @__PURE__ */ I("ZodUUID", (e, t) => {
  tp.init(e, t), ke.init(e, t);
}), G_ = /* @__PURE__ */ I("ZodURL", (e, t) => {
  lp.init(e, t), ke.init(e, t);
}), Y_ = /* @__PURE__ */ I("ZodEmoji", (e, t) => {
  cp.init(e, t), ke.init(e, t);
}), X_ = /* @__PURE__ */ I("ZodNanoID", (e, t) => {
  up.init(e, t), ke.init(e, t);
}), Q_ = /* @__PURE__ */ I("ZodCUID", (e, t) => {
  dp.init(e, t), ke.init(e, t);
}), q_ = /* @__PURE__ */ I("ZodCUID2", (e, t) => {
  fp.init(e, t), ke.init(e, t);
}), eg = /* @__PURE__ */ I("ZodULID", (e, t) => {
  hp.init(e, t), ke.init(e, t);
}), tg = /* @__PURE__ */ I("ZodXID", (e, t) => {
  pp.init(e, t), ke.init(e, t);
}), ng = /* @__PURE__ */ I("ZodKSUID", (e, t) => {
  mp.init(e, t), ke.init(e, t);
}), sg = /* @__PURE__ */ I("ZodIPv4", (e, t) => {
  bp.init(e, t), ke.init(e, t);
}), ig = /* @__PURE__ */ I("ZodIPv6", (e, t) => {
  $p.init(e, t), ke.init(e, t);
}), og = /* @__PURE__ */ I("ZodCIDRv4", (e, t) => {
  kp.init(e, t), ke.init(e, t);
}), rg = /* @__PURE__ */ I("ZodCIDRv6", (e, t) => {
  xp.init(e, t), ke.init(e, t);
}), ag = /* @__PURE__ */ I("ZodBase64", (e, t) => {
  Ep.init(e, t), ke.init(e, t);
}), lg = /* @__PURE__ */ I("ZodBase64URL", (e, t) => {
  Cp.init(e, t), ke.init(e, t);
}), cg = /* @__PURE__ */ I("ZodE164", (e, t) => {
  Tp.init(e, t), ke.init(e, t);
}), ug = /* @__PURE__ */ I("ZodJWT", (e, t) => {
  Ap.init(e, t), ke.init(e, t);
}), fc = /* @__PURE__ */ I(
  "ZodNumber",
  (e, t) => {
    Vl.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => u_(e, n, s, i), e.isFinite = !0;
  },
  /* @__PURE__ */ Pl({
    minValue: (e) => {
      const { minimum: t, exclusiveMinimum: n } = St(e);
      return Math.max(t ?? Number.NEGATIVE_INFINITY, n ?? Number.NEGATIVE_INFINITY);
    },
    maxValue: (e) => {
      const { maximum: t, exclusiveMaximum: n } = St(e);
      return Math.min(t ?? Number.POSITIVE_INFINITY, n ?? Number.POSITIVE_INFINITY);
    },
    isInt: (e) => {
      const { isInt: t, multipleOf: n } = St(e);
      return !!t || !!(n != null && n.some(Number.isSafeInteger));
    },
    format: (e) => St(e).format ?? null
  }, {
    gt(e, t) {
      return this.check(/* @__PURE__ */ Cr(e, t));
    },
    gte(e, t) {
      return this.check(/* @__PURE__ */ $i(e, t));
    },
    min(e, t) {
      return this.check(/* @__PURE__ */ $i(e, t));
    },
    lt(e, t) {
      return this.check(/* @__PURE__ */ Or(e, t));
    },
    lte(e, t) {
      return this.check(/* @__PURE__ */ wi(e, t));
    },
    max(e, t) {
      return this.check(/* @__PURE__ */ wi(e, t));
    },
    int(e) {
      return this.check(Nr(e));
    },
    safe(e) {
      return this.check(Nr(e));
    },
    positive(e) {
      return this.check(/* @__PURE__ */ Cr(0, e));
    },
    nonnegative(e) {
      return this.check(/* @__PURE__ */ $i(0, e));
    },
    negative(e) {
      return this.check(/* @__PURE__ */ Or(0, e));
    },
    nonpositive(e) {
      return this.check(/* @__PURE__ */ wi(0, e));
    },
    multipleOf(e, t) {
      return this.check(/* @__PURE__ */ Tr(e, t));
    },
    step(e, t) {
      return this.check(/* @__PURE__ */ Tr(e, t));
    },
    finite() {
      return this;
    }
  })
);
function V(e) {
  return /* @__PURE__ */ Nm(fc, e);
}
const dg = /* @__PURE__ */ I("ZodNumberFormat", (e, t) => {
  Pp.init(e, t), fc.init(e, t);
});
function Nr(e) {
  return /* @__PURE__ */ Zm(dg, e);
}
const fg = /* @__PURE__ */ I("ZodBoolean", (e, t) => {
  zp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => d_(e, n, s);
});
function Me(e) {
  return /* @__PURE__ */ Fm(fg, e);
}
const hg = /* @__PURE__ */ I("ZodUnknown", (e, t) => {
  Mp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => h_();
});
function Zr() {
  return /* @__PURE__ */ Lm(hg);
}
const pg = /* @__PURE__ */ I("ZodNever", (e, t) => {
  jp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => f_(e, n, s);
});
function mg(e) {
  return /* @__PURE__ */ Um(pg, e);
}
const _g = /* @__PURE__ */ I("ZodArray", (e, t) => {
  ko(), Np.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => g_(e, n, s, i), e.element = t.element;
}, {
  min(e, t) {
    return this.check(/* @__PURE__ */ Ls(e, t));
  },
  nonempty(e) {
    return this.check(/* @__PURE__ */ Ls(1, e));
  },
  max(e, t) {
    return this.check(/* @__PURE__ */ Ql(e, t));
  },
  length(e, t) {
    return this.check(/* @__PURE__ */ ql(e, t));
  },
  unwrap() {
    return this.element;
  }
});
function J(e, t) {
  return /* @__PURE__ */ e_(_g, e, t);
}
const gg = /* @__PURE__ */ I("ZodObject", (e, t) => {
  ko(), Lp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => y_(e, n, s, i), Zf(e, "shape", (n) => n._zod.def.shape, !1);
}, {
  keyof() {
    return te(Object.keys(this._zod.def.shape));
  },
  catchall(e) {
    return this.clone(qe(this._zod.def, { catchall: e }));
  },
  passthrough() {
    return this.clone(qe(this._zod.def, { catchall: Zr() }));
  },
  loose() {
    return this.clone(qe(this._zod.def, { catchall: Zr() }));
  },
  strict() {
    return this.clone(qe(this._zod.def, { catchall: mg() }));
  },
  strip() {
    return this.clone(qe(this._zod.def, { catchall: void 0 }));
  },
  extend(e) {
    return Cf(this, e);
  },
  safeExtend(e) {
    return Tf(this, e);
  },
  merge(e) {
    return If(this, e);
  },
  pick(e) {
    return Ef(this, e);
  },
  omit(e) {
    return Of(this, e);
  },
  partial(...e) {
    return cr(hc, this, e[0]);
  },
  exactPartial(...e) {
    return cr(pc, this, e[0], "exactPartial");
  },
  required(...e) {
    return Af(mc, this, e[0]);
  }
});
function X(e, t) {
  const n = {
    type: "object",
    shape: e ?? {},
    ...G(t)
  };
  return new gg(n);
}
const yg = /* @__PURE__ */ I("ZodUnion", (e, t) => {
  Up.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => v_(e, n, s, i), e.options = t.options;
});
function vg(e, t) {
  return new yg({
    type: "union",
    options: e,
    ...G(t)
  });
}
const bg = /* @__PURE__ */ I("ZodIntersection", (e, t) => {
  Bp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => b_(e, n, s, i);
});
function wg(e, t) {
  return new bg({
    type: "intersection",
    left: e,
    right: t
  });
}
const Wi = /* @__PURE__ */ I("ZodEnum", (e, t) => {
  Kp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (s, i, o) => p_(e, s, i), e.enum = t.entries, e.options = [...e._zod.values];
  const n = new Set(Object.keys(t.entries));
  e.extract = (s, i) => {
    const o = {};
    for (const r of s)
      if (n.has(r))
        o[r] = t.entries[r];
      else
        throw new Error(`Key ${r} not found in enum`);
    return new Wi({
      ...t,
      checks: [],
      ...G(i),
      entries: o
    });
  }, e.exclude = (s, i) => {
    const o = { ...t.entries };
    for (const r of s)
      if (n.has(r))
        delete o[r];
      else
        throw new Error(`Key ${r} not found in enum`);
    return new Wi({
      ...t,
      checks: [],
      ...G(i),
      entries: o
    });
  };
});
function te(e, t) {
  const n = Array.isArray(e) ? Object.fromEntries(e.map((s) => [s, s])) : e;
  return new Wi({
    type: "enum",
    entries: n,
    ...G(t)
  });
}
const $g = /* @__PURE__ */ I("ZodTransform", (e, t) => {
  ko(), Vp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => __(e, n, s, i), e._zod.parse = (n, s) => {
    if (s.direction === "backward")
      throw new zl(e.constructor.name);
    n.addIssue = (o) => {
      if (typeof o == "string")
        n.issues.push(ss(o, n.value, t));
      else {
        const r = o;
        r.fatal && (r.continue = !1), r.code ?? (r.code = "custom"), "input" in r || (r.input = n.value), r.inst ?? (r.inst = e), n.issues.push(ss(r));
      }
    };
    const i = t.transform(n.value, n);
    return i instanceof Promise ? i.then((o) => (n.value = o, n)) : (n.value = i, n);
  };
});
function kg(e) {
  return new $g({
    type: "transform",
    transform: e
  });
}
const hc = /* @__PURE__ */ I("ZodOptional", (e, t) => {
  Hl.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => uc(e, n, s, i), e.unwrap = () => e._zod.def.innerType;
});
function Fr(e) {
  return new hc({
    type: "optional",
    innerType: e
  });
}
const pc = /* @__PURE__ */ I("ZodExactOptional", (e, t) => {
  Jp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => uc(e, n, s, i), e.unwrap = () => e._zod.def.innerType;
});
function Sg(e) {
  return new pc({
    type: "optional",
    innerType: e
  });
}
const xg = /* @__PURE__ */ I("ZodNullable", (e, t) => {
  Wp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => w_(e, n, s, i), e.unwrap = () => e._zod.def.innerType;
});
function Lr(e) {
  return new xg({
    type: "nullable",
    innerType: e
  });
}
const Eg = /* @__PURE__ */ I("ZodDefault", (e, t) => {
  Hp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => k_(e, n, s, i), e.unwrap = () => e._zod.def.innerType, e.removeDefault = e.unwrap;
});
function Og(e, t) {
  return new Eg({
    type: "default",
    innerType: e,
    get defaultValue() {
      return typeof t == "function" ? t() : El(t);
    }
  });
}
const Cg = /* @__PURE__ */ I("ZodPrefault", (e, t) => {
  Gp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => S_(e, n, s, i), e.unwrap = () => e._zod.def.innerType;
});
function Tg(e, t) {
  return new Cg({
    type: "prefault",
    innerType: e,
    get defaultValue() {
      return typeof t == "function" ? t() : El(t);
    }
  });
}
const mc = /* @__PURE__ */ I("ZodNonOptional", (e, t) => {
  Yp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => $_(e, n, s, i), e.unwrap = () => e._zod.def.innerType;
});
function Ig(e, t) {
  return new mc({
    type: "nonoptional",
    innerType: e,
    ...G(t)
  });
}
const Ag = /* @__PURE__ */ I("ZodCatch", (e, t) => {
  Xp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => x_(e, n, s, i), e.unwrap = () => e._zod.def.innerType, e.removeCatch = e.unwrap;
});
function Pg(e, t) {
  return new Ag({
    type: "catch",
    innerType: e,
    catchValue: typeof t == "function" ? t : Lf(t)
  });
}
const zg = /* @__PURE__ */ I("ZodPipe", (e, t) => {
  Qp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => E_(e, n, s, i), e.in = t.in, e.out = t.out;
});
function Ur(e, t) {
  return new zg({
    type: "pipe",
    in: e,
    out: t
    // ...util.normalizeParams(params),
  });
}
const Mg = /* @__PURE__ */ I("ZodReadonly", (e, t) => {
  qp.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => O_(e, n, s, i), e.unwrap = () => e._zod.def.innerType;
});
function jg(e) {
  return new Mg({
    type: "readonly",
    innerType: e
  });
}
const Rg = /* @__PURE__ */ I("ZodCustom", (e, t) => {
  em.init(e, t), Ce.init(e, t), e._zod.processJSONSchema = (n, s, i) => m_(e, n, s, i);
});
function Dg(e, t = {}) {
  return /* @__PURE__ */ t_(Rg, e, t);
}
function Ng(e, t) {
  return /* @__PURE__ */ n_(e, t);
}
const _c = te(["npc", "faction", "region"]), Zg = te([
  "active",
  "sleeping_auto",
  "sleeping_manual",
  "deceased",
  "archived"
]), Fg = te(["episodic", "rumor", "reflection", "pinned"]), So = te(["witnessed", "told", "inferred", "rumor", "system"]), gc = te(["promise", "personal_plot", "world_plot", "schedule"]), Lg = te([
  "active",
  "incubating",
  "converging",
  "completed",
  "missed",
  "cancelled"
]), Vt = te(["public", "secret"]), Ug = te(["latent", "ripe", "adopted", "dead"]), yc = te(["low", "mid", "high"]), Bg = te(["内敛", "常规", "外放", "慢热", "病娇"]), Kg = te(["calm", "living", "wild"]), Br = X({
  auto_update: Me().default(!0),
  lag_one_floor: Me().default(!1),
  faction_turn: Me().default(!1),
  backstage_theater: Me().default(!1),
  physiology: Me().default(!1),
  stance: Me().default(!0),
  sync_enabled: Me().default(!1),
  sync_vectors: Me().default(!1),
  max_turns: V().int().min(2).max(12).default(8),
  autonomy: Kg.default("living")
}), Vg = X({
  chat_id: b(),
  title: b(),
  head_rev_id: b().nullable().default(null),
  cleared_after_floor: V().int().nullable().default(null),
  switches: Br.default(() => Br.parse({})),
  sync_cursor: X({
    remote_manifest_etag: b().optional(),
    last_synced_at: V().optional()
  }).default({}),
  updated_at: V()
}), Jg = X({
  medium: b(),
  message: b(),
  stage: te(["delivered", "escalated"]).default("delivered"),
  unanswered_rounds: V().int().min(0).default(0)
}), Kr = X({
  location_region_id: b().nullable().default(null),
  location_detail: b().default(""),
  doing: b().default(""),
  mood_state: b().default(""),
  next_intent: b().default(""),
  attire_items: b().optional(),
  injury_stamina: b().optional(),
  afterglow_note: b().optional(),
  proactive_reach: Jg.nullable().optional(),
  last_voice_snippet: b().optional(),
  core_changed_at_time: b().default(""),
  core_stagnant_rounds: V().int().min(0).default(0),
  changed_fields: J(b()).default([])
}), Wg = X({
  applicable: Me().default(!0),
  cycle_length_days: V().int().min(20).max(40).optional(),
  cycle_day: V().int().min(1).max(40).optional(),
  phase: b().optional(),
  conception_day: V().nullable().optional(),
  pregnancy_week: V().min(0).max(45).optional(),
  lactation_month: V().min(0).max(36).optional(),
  awareness: te(["未知", "疑似", "已确认"]).default("未知"),
  protection: b().optional(),
  last_checked_day: V().nullable().optional(),
  warnings: J(b()).default([])
}), Hg = X({
  entity_id: b(),
  kind: _c,
  name: b(),
  aliases: J(b()).default([]),
  avatar_ref: b().optional(),
  identity_anchor: b().default(""),
  speech_habit: b().optional(),
  birth_date: b().optional(),
  locked_fields: J(b()).default([]),
  status: Zg.default("active"),
  deceased_at: b().optional(),
  deceased_reason: b().optional(),
  // 组织专属（仅 faction_turn 开启时参与推演）
  doctrine: b().optional(),
  leverage: b().optional(),
  // 地区专属
  ruler_faction_id: b().nullable().optional(),
  // 恋爱模块字段（标记即开）
  romance_enabled: Me().optional(),
  romance_temperament: Bg.optional(),
  // 女性生理监测模块（默认关）
  physiology: Wg.optional(),
  last_mentioned_floor: V().int().default(0),
  last_mentioned_day: V().nullable().default(null),
  state: Kr.default(() => Kr.parse({}))
}), Gg = X({
  metric_id: b(),
  name: b(),
  kind: te(["pressure", "growth"]),
  value: V().min(0).max(100),
  trend: te(["rising", "stable", "falling"]).default("stable"),
  region_id: b().nullable().default(null),
  faction_id: b().nullable().default(null),
  visibility: Vt.default("public"),
  rationale: b().default("")
}), Yg = X({
  thread_id: b(),
  kind: gc,
  owner_id: b().nullable().default(null),
  counterparty_ids: J(b()).default([]),
  location_region_id: b().nullable().default(null),
  title: b(),
  content: b(),
  frozen: Me().default(!1),
  source_quote: b().optional(),
  visibility: Vt.default("public"),
  status: Lg.default("active"),
  catalyst: b().optional(),
  due_day: V().nullable().default(null),
  due_label: b().optional(),
  missed_outcome: b().optional(),
  risk_level: yc.optional(),
  result: b().optional(),
  resolved_mode: te(["on_scene", "offscreen", "auto_missed", "manual"]).optional(),
  last_progress_time: b().default(""),
  stagnant_rounds: V().int().min(0).default(0)
}), Xg = X({
  rev_id: b(),
  floor: V().int(),
  story_time: b(),
  axis: te(["stance", "affection", "desire", "diplomacy"]),
  value: V().min(0).max(100),
  stage_label: b(),
  reason: b()
}), Qg = X({
  from_id: b(),
  to_id: b(),
  summary: b().default(""),
  stance_value: V().min(0).max(100).optional(),
  stance_stage: b().optional(),
  stance_daily_gain: V().optional(),
  stance_daily_key: b().optional(),
  affection_value: V().min(0).max(100).optional(),
  affection_stage: b().optional(),
  affection_daily_gain: V().optional(),
  affection_daily_key: b().optional(),
  desire_value: V().min(0).max(100).optional(),
  desire_stage: b().optional(),
  formal_title: b().optional(),
  tags: J(b()).default([]),
  last_interaction_day: V().nullable().optional(),
  history_points: J(Xg).default([])
}), qg = X({
  rumor_id: b(),
  source_event_id: b().optional(),
  status: Ug.default("latent"),
  core_fact: b(),
  mutated_text: b(),
  channels: J(b()).default([]),
  earliest_reveal_day: V(),
  ttl_days: V().positive().default(7),
  visibility: Vt.default("public")
}), ey = X({
  edge_id: b(),
  subject_id: b(),
  relation: te(["实为", "曝光为", "隶属真相"]),
  object_id: b(),
  reveal_order: V().int().min(0),
  evidence_memory_id: b().optional(),
  locked: Me().default(!1)
}), ty = X({
  trace_id: b(),
  place_key: b(),
  source_entity_id: b().nullable().default(null),
  description: b(),
  expires_day: V().nullable().default(null)
}), vc = X({
  entities: J(Hg).default([]),
  metrics: J(Gg).default([]),
  threads: J(Yg).default([]),
  relations: J(Qg).default([]),
  rumors: J(qg).default([]),
  disclosure_edges: J(ey).default([]),
  place_traces: J(ty).default([]),
  last_round_highlights: J(b()).default([]),
  last_faction_turn_day: V().nullable().default(null)
});
X({
  rev_id: b(),
  chat_id: b(),
  floor: V().int(),
  swipe_id: V().int().default(0),
  parent_rev_id: b().nullable().default(null),
  story_time: b().default(""),
  story_day: V().nullable().default(null),
  story_order: V().int().min(0).default(0),
  floor_content_hash: b().default(""),
  player_region_id: b().nullable().default(null),
  stage1_ok: Me().default(!1),
  stage2_status: te(["ok", "skipped", "degraded", "failed"]).default("skipped"),
  created_at: V(),
  snapshot: vc
});
X({
  memory_id: b(),
  chat_id: b(),
  kind: Fg.default("episodic"),
  owner_ids: J(b()).default([]),
  entity_ids: J(b()).default([]),
  concepts: J(b()).default([]),
  summary: b(),
  full_text: b().optional(),
  source_type: So,
  source_detail: b().default(""),
  is_fallible: Me().optional(),
  truth_ref_id: b().optional(),
  salience: te(["milestone", "high", "normal", "low"]).default("normal"),
  pinned: Me().default(!1),
  locked: Me().default(!1),
  reveal_order: V().int().min(0).default(0),
  created_rev_id: b(),
  content_hash: b(),
  story_time: b().default(""),
  story_day: V().nullable().default(null),
  created_at: V()
});
X({
  memory_id: b(),
  model: b(),
  chat_id: b(),
  dimension: V().int().positive(),
  content_hash: b(),
  vec_f32b64: b(),
  updated_at: V()
});
const ny = X({
  speaker_id: b(),
  speaker_name: b(),
  text: b(),
  private_reflection: b().optional()
});
X({
  scene_id: b(),
  chat_id: b(),
  rev_id: b(),
  kind: te(["round_note", "backstage_theater", "on_demand_theater"]).default("round_note"),
  title: b(),
  summary: b(),
  focal_highlights: J(b()).default([]),
  participant_ids: J(b()).default([]),
  location_region_id: b().nullable().default(null),
  visibility: Vt.default("public"),
  narrative_markdown: b(),
  turns: J(ny).optional(),
  created_at: V()
});
const bc = X({
  prompt: V().int().min(0).default(0),
  completion: V().int().min(0).default(0),
  cached: V().int().min(0).default(0)
}), sy = X({
  turn: V().int(),
  kind: te(["tools", "final", "final_forced"]),
  llm_ms: V(),
  tool_ms: V(),
  usage: bc,
  calls: J(
    X({
      name: b(),
      args_preview: b(),
      summary: b(),
      ms: V()
    })
  )
});
X({
  run_id: b(),
  chat_id: b(),
  rev_id: b().nullable().default(null),
  floor: V().int(),
  created_at: V(),
  duration_ms: V(),
  stage1_usage: bc,
  stage2_turns: J(sy).default([]),
  memory_mode: te(["full", "degraded_no_l3", "degraded_no_l2", "fallback_local"]).default("fallback_local"),
  degrade_reasons: J(b()).default([]),
  error: b().optional()
});
const iy = X({
  entity_name: b(),
  kind: te(["init", "shift"]).default("shift"),
  direction: te(["拉近", "疏远"]).optional(),
  strength: te(["微", "小", "中", "大"]).optional(),
  init_stage: te(["对立", "提防", "路人", "相熟", "交好", "亲近"]).optional(),
  evidence: b()
}), oy = X({
  entity_name: b(),
  axis: te(["init", "affection", "desire", "title", "tags"]),
  type: b(),
  strength: te(["微", "小", "中", "大"]).optional(),
  init_affection_stage: b().optional(),
  init_desire_stage: b().optional(),
  init_title: b().optional(),
  tags: J(b()).optional(),
  evidence: b().default("")
}), ry = X({
  entity_name: b(),
  kind: te(["init", "intercourse", "awareness", "birth"]),
  protection: b().optional(),
  count: V().int().min(1).max(10).default(1),
  awareness: te(["未知", "疑似", "已确认"]).optional(),
  applicable: Me().optional(),
  cycle_day: V().int().min(1).max(40).optional(),
  evidence: b().default("")
}), ay = X({
  story_time: b().default(""),
  time_span_hours: V().min(0).optional(),
  player_location: b().default(""),
  presence_map: J(
    X({
      name: b(),
      mode: te(["on_scene", "mentioned", "remote"])
    })
  ).default([]),
  new_entities: J(
    X({
      name: b(),
      kind: _c.default("npc"),
      identity_anchor: b().default(""),
      speech_habit: b().optional(),
      location_detail: b().optional(),
      aliases: J(b()).optional()
    })
  ).default([]),
  on_scene_updates: J(
    X({
      name: b(),
      doing: b().optional(),
      mood_state: b().optional(),
      next_intent: b().optional(),
      location_detail: b().optional(),
      attire_items: b().optional(),
      injury_stamina: b().optional(),
      afterglow_note: b().optional()
    })
  ).default([]),
  new_promises: J(
    X({
      owner_name: b(),
      title: b(),
      content: b(),
      source_quote: b().default(""),
      due_day: V().nullable().optional(),
      due_label: b().optional()
    })
  ).default([]),
  resolved_promise_ids: J(
    X({
      thread_id: b(),
      status: te(["completed", "cancelled"]),
      result: b().default("")
    })
  ).default([]),
  stance_events: J(iy).default([]),
  romance_events: J(oy).default([]),
  physiology_events: J(ry).default([]),
  memory_events: J(
    X({
      owner_names: J(b()).default([]),
      entity_names: J(b()).default([]),
      summary: b(),
      source_type: So.default("witnessed"),
      source_detail: b().default(""),
      salience: te(["milestone", "high", "normal", "low"]).default("normal")
    })
  ).default([]),
  world_ripples: J(
    X({
      title: b(),
      content: b(),
      visibility: Vt.default("public"),
      channels: J(b()).default([]),
      mutated_text: b().optional()
    })
  ).default([]),
  deceased_reports: J(
    X({
      name: b(),
      deceased_at: b().default(""),
      reason: b().default("")
    })
  ).default([])
}), Vr = X({
  narrative_note: b().default(""),
  focal_highlights: J(b()).default([]),
  voice_snippets: J(X({ entity_name: b(), text: b() })).default([]),
  entity_updates: J(
    X({
      entity_id: b().optional(),
      name: b(),
      doing: b().optional(),
      mood_state: b().optional(),
      next_intent: b().optional(),
      location_detail: b().optional(),
      location_region_id: b().nullable().optional(),
      afterglow_note: b().optional(),
      doctrine: b().optional(),
      leverage: b().optional(),
      proactive_reach: X({ medium: b(), message: b() }).nullable().optional()
    })
  ).default([]),
  thread_ops: J(
    X({
      op: te(["add", "update", "complete", "cancel"]),
      thread_id: b().optional(),
      kind: gc.optional(),
      owner_id: b().nullable().optional(),
      title: b().optional(),
      content: b().optional(),
      visibility: Vt.optional(),
      catalyst: b().optional(),
      due_day: V().nullable().optional(),
      due_label: b().optional(),
      missed_outcome: b().optional(),
      risk_level: yc.optional(),
      result: b().optional()
    })
  ).default([]),
  metric_ops: J(
    X({
      metric_id: b().optional(),
      name: b(),
      kind: te(["pressure", "growth"]).default("pressure"),
      delta: V().optional(),
      value: V().optional(),
      trend: te(["rising", "stable", "falling"]).optional(),
      region_id: b().nullable().optional(),
      faction_id: b().nullable().optional(),
      visibility: Vt.default("public"),
      rationale: b().default("")
    })
  ).default([]),
  rumor_ops: J(
    X({
      op: te(["add", "mutate", "adopt"]),
      rumor_id: b().optional(),
      core_fact: b().optional(),
      mutated_text: b().optional(),
      channels: J(b()).optional(),
      earliest_reveal_day: V().optional(),
      ttl_days: V().positive().optional(),
      visibility: Vt.optional()
    })
  ).default([]),
  disclosure_ops: J(
    X({
      subject_id: b(),
      relation: te(["实为", "曝光为", "隶属真相"]),
      object_id: b(),
      reveal_order: V().int().min(0).optional()
    })
  ).default([]),
  place_traces: J(
    X({
      place_key: b(),
      source_entity_id: b().nullable().optional(),
      description: b(),
      expires_day: V().nullable().optional()
    })
  ).default([]),
  memory_appends: J(
    X({
      owner_ids: J(b()).default([]),
      entity_ids: J(b()).default([]),
      concepts: J(b()).default([]),
      summary: b(),
      full_text: b().optional(),
      source_type: So,
      source_detail: b().default(""),
      is_fallible: Me().optional(),
      salience: te(["milestone", "high", "normal", "low"]).default("normal")
    })
  ).default([]),
  reflections: J(
    X({
      entity_id: b(),
      trigger: b().default(""),
      insight: b()
    })
  ).default([]),
  faction_turn_ran: Me().optional()
});
function ly(e, t = e) {
  return Vg.parse({
    chat_id: e,
    title: t,
    head_rev_id: null,
    cleared_after_floor: null,
    updated_at: Date.now()
  });
}
function cy() {
  return vc.parse({});
}
function wc(e) {
  return structuredClone(e);
}
function Gt(e) {
  const t = String(e ?? "");
  let n = 2166136261;
  for (let s = 0; s < t.length; s++)
    n ^= t.charCodeAt(s), n = Math.imul(n, 16777619);
  return (n >>> 0).toString(16).padStart(8, "0");
}
function Le(e) {
  const t = Math.random().toString(36).slice(2, 8);
  return `${e}_${Date.now().toString(36)}_${t}`;
}
function $c(e) {
  return `elsewhere_world/${e.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48)}_${Gt(e)}`;
}
function uy(e = fetch) {
  return {
    async readJson(t) {
      const n = await e(`/user/files/${t}?t=${Date.now()}`, { cache: "no-store" });
      if (n.status === 404) return null;
      if (!n.ok) throw new Error(`Sync read failed: HTTP ${n.status}`);
      return await n.json();
    },
    async writeJson(t, n) {
      const s = JSON.stringify(n), i = typeof btoa == "function" ? btoa(unescape(encodeURIComponent(s))) : Buffer.from(s, "utf8").toString("base64"), o = t.replace(/\//g, "__"), r = await e("/api/files/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: o, data: i })
      });
      if (!r.ok) throw new Error(`Sync upload failed: HTTP ${r.status}`);
    }
  };
}
async function dy(e, t, n) {
  const s = $c(n), i = await t.readJson(`${s}/manifest.json`);
  if (!i) return { status: "noop" };
  const o = await e.getChat(n);
  if ((o == null ? void 0 : o.sync_cursor.remote_manifest_etag) === i.etag)
    return { status: "noop" };
  let r = 0;
  const a = await t.readJson(`${s}/${i.files.head_snapshot}`);
  a && (await e.saveRevision(a, !0), r++);
  const l = await t.readJson(`${s}/${i.files.memories}`);
  Array.isArray(l) && l.length > 0 && (await e.upsertMemories(l), r++);
  for (const d of i.files.scenes) {
    const u = await t.readJson(`${s}/${d}`);
    u && (await e.saveScene(u), r++);
  }
  return o && (o.head_rev_id = i.head_rev_id ?? o.head_rev_id, o.sync_cursor = { remote_manifest_etag: i.etag, last_synced_at: Date.now() }, o.updated_at = Date.now(), await e.saveChat(o)), { status: "synced", direction: "pull", head_rev_id: i.head_rev_id, files_count: r };
}
async function fy(e, t, n, s) {
  const i = await e.getChat(n);
  if (!(i != null && i.head_rev_id)) return { status: "noop" };
  const o = $c(n), r = await t.readJson(`${o}/manifest.json`), a = await e.listRevisions(n), l = vn(a, i.head_rev_id);
  if (!(s != null && s.force) && r && r.etag !== i.sync_cursor.remote_manifest_etag && r.head_rev_id && !l.has(r.head_rev_id))
    return {
      status: "conflict",
      local_head: i.head_rev_id,
      remote_head: r.head_rev_id
    };
  const d = await e.getRevision(i.head_rev_id);
  if (!d) return { status: "noop" };
  const u = await e.listMemories(n, { revIds: l }), c = await e.listScenes(n, void 0, 40), h = new Set((r == null ? void 0 : r.files.scenes) ?? []);
  await t.writeJson(`${o}/head-snapshot.json`, d), await t.writeJson(`${o}/memories.json`, u);
  let y = 2;
  const v = [];
  for (const p of c) {
    const f = `scenes/${p.scene_id}.json`;
    v.push(f), h.has(f) || (await t.writeJson(`${o}/${f}`, p), y++);
  }
  const _ = Gt(`${d.rev_id}:${u.length}:${v.length}:${Date.now()}`), m = {
    chat_id: n,
    schema_ver: 1,
    head_rev_id: d.rev_id,
    etag: _,
    updated_at: Date.now(),
    files: {
      head_snapshot: "head-snapshot.json",
      memories: "memories.json",
      scenes: v
    }
  };
  return await t.writeJson(`${o}/manifest.json`, m), y++, i.sync_cursor = { remote_manifest_etag: _, last_synced_at: Date.now() }, i.updated_at = Date.now(), await e.saveChat(i), { status: "synced", direction: "push", head_rev_id: d.rev_id, files_count: y };
}
const kc = "elsewhere_world_llm_config_v1", Sc = "elsewhere_world_memory_config_v1", Jr = "elsewhere_world_entry";
function xc() {
  return globalThis.SillyTavern;
}
function hy() {
  return globalThis.TavernHelper;
}
function Ec() {
  try {
    const e = localStorage.getItem(kc);
    if (e) {
      const t = JSON.parse(e);
      return {
        baseUrl: String(t.baseUrl ?? ""),
        apiKey: String(t.apiKey ?? ""),
        model: String(t.model ?? ""),
        temperature: typeof t.temperature == "number" ? t.temperature : 0.3,
        maxTokens: typeof t.maxTokens == "number" ? t.maxTokens : 4096
      };
    }
  } catch {
  }
  return { baseUrl: "", apiKey: "", model: "", temperature: 0.3, maxTokens: 4096 };
}
function py(e) {
  try {
    localStorage.setItem(kc, JSON.stringify(e));
  } catch {
  }
}
function Oc() {
  try {
    const e = localStorage.getItem(Sc);
    if (e) return JSON.parse(e);
  } catch {
  }
  return {};
}
function my(e) {
  try {
    localStorage.setItem(Sc, JSON.stringify(e));
  } catch {
  }
}
function Bt() {
  var t, n;
  const e = (n = (t = xc()) == null ? void 0 : t.getContext) == null ? void 0 : n.call(t);
  return !(e != null && e.chatId) || !Array.isArray(e.chat) ? null : {
    chatId: e.chatId,
    title: e.name2 || e.chatId,
    messages: e.chat.map((s, i) => ({
      floor: i,
      isUser: !!s.is_user,
      swipeId: Number(s.swipe_id ?? 0),
      text: String(s.mes ?? "")
    }))
  };
}
function _y(e) {
  const t = document.querySelector("#send_textarea");
  return t ? (t.value = e, t.dispatchEvent(new Event("input", { bubbles: !0 })), t.focus(), !0) : !1;
}
async function gy(e) {
  var r, a;
  const t = hy();
  if (!(t != null && t.getWorldbook) || !(t != null && t.replaceWorldbook)) return !1;
  const n = ((r = t.getChatWorldbookName) == null ? void 0 : r.call(t)) || ((a = t.getCurrentCharPrimaryLorebook) == null ? void 0 : a.call(t)) || null;
  if (!n) return !1;
  const i = (await t.getWorldbook(n)).filter((l) => {
    const d = l.extra;
    return !(d && d[Jr] === !0);
  }), o = e.map((l, d) => ({
    name: l.comment,
    enabled: !0,
    strategy: l.constant ? { type: "constant", keys: [] } : { type: "selective", keys: l.keys },
    position: { type: "after_character_definition", order: 900 + d },
    content: l.content,
    recursion: { prevent_incoming: !0, prevent_outgoing: !0, delay_until: null },
    extra: { [Jr]: !0, role: l.role, specId: l.id }
  }));
  return await t.replaceWorldbook(n, [...i, ...o]), !0;
}
function yy(e) {
  var i, o;
  const t = (o = (i = xc()) == null ? void 0 : i.getContext) == null ? void 0 : o.call(i), n = t == null ? void 0 : t.eventSource, s = t == null ? void 0 : t.event_types;
  !n || !s || (s.MESSAGE_RECEIVED && e.onMessageReceived && n.on(s.MESSAGE_RECEIVED, (r) => {
    var a;
    return (a = e.onMessageReceived) == null ? void 0 : a.call(e, Number(r ?? 0));
  }), s.MESSAGE_DELETED && e.onMessageDeleted && n.on(s.MESSAGE_DELETED, () => {
    var a;
    const r = Bt();
    (a = e.onMessageDeleted) == null || a.call(e, r ? Math.max(-1, r.messages.length - 1) : -1);
  }), s.MESSAGE_SWIPED && e.onMessageSwiped && n.on(s.MESSAGE_SWIPED, (r) => {
    var u;
    const a = Bt(), l = Number(r ?? 0), d = a == null ? void 0 : a.messages.find((c) => c.floor === l);
    (u = e.onMessageSwiped) == null || u.call(e, l, (d == null ? void 0 : d.swipeId) ?? 0);
  }), s.MESSAGE_EDITED && e.onMessageEdited && n.on(s.MESSAGE_EDITED, (r) => {
    var u;
    const a = Bt(), l = Number(r ?? 0), d = a == null ? void 0 : a.messages.find((c) => c.floor === l);
    d && ((u = e.onMessageEdited) == null || u.call(e, l, d.text));
  }), s.CHAT_CHANGED && e.onChatChanged && n.on(s.CHAT_CHANGED, () => {
    var a;
    const r = Bt();
    r && ((a = e.onChatChanged) == null || a.call(e, r.chatId));
  }));
}
const vy = { class: "ew-page" }, by = { class: "ew-card ew-between" }, wy = { class: "ew-muted" }, $y = { key: 0 }, ky = {
  key: 0,
  class: "ew-progress",
  style: { "margin-top": "6px" }
}, Sy = { class: "ew-row" }, xy = ["disabled"], Ey = ["disabled"], Oy = {
  key: 0,
  class: "ew-card"
}, Cy = {
  class: "ew-row",
  style: { "margin-bottom": "8px" }
}, Ty = ["onClick"], Iy = {
  class: "ew-grid",
  style: { "margin-bottom": "8px" }
}, Ay = { class: "ew-row" }, Py = ["disabled"], zy = {
  key: 1,
  class: "ew-card"
}, My = { style: { margin: "0", "padding-left": "18px", display: "flex", "flex-direction": "column", gap: "6px" } }, jy = {
  key: 2,
  class: "ew-card"
}, Ry = { style: { display: "flex", "flex-direction": "column", gap: "10px" } }, Dy = {
  class: "ew-between",
  style: { "margin-bottom": "4px" }
}, Ny = {
  class: "ew-pill is-accent",
  style: { "margin-left": "6px" }
}, Zy = {
  key: 0,
  class: "ew-pill is-warn",
  style: { "margin-left": "4px" }
}, Fy = { class: "ew-row" }, Ly = ["onClick"], Uy = ["onClick"], By = { class: "ew-letter-body" }, Ky = {
  key: 3,
  class: "ew-card"
}, Vy = { style: { display: "flex", "flex-direction": "column", gap: "8px" } }, Jy = {
  class: "ew-muted",
  style: { "margin-left": "8px" }
}, Wy = ["disabled", "onClick"], Hy = { class: "ew-card" }, Gy = {
  key: 0,
  class: "ew-muted",
  style: { margin: "0" }
}, Yy = {
  key: 1,
  style: { display: "flex", "flex-direction": "column", gap: "10px" }
}, Xy = {
  class: "ew-between",
  style: { "margin-bottom": "8px" }
}, Qy = {
  key: 0,
  class: "ew-theater-turns"
}, qy = { class: "ew-turn-name" }, ev = { style: { "line-height": "1.55" } }, tv = {
  key: 0,
  class: "ew-voice",
  style: { "margin-top": "6px" }
}, nv = {
  key: 1,
  style: { margin: "0", "white-space": "pre-wrap", "line-height": "1.55" }
}, sv = /* @__PURE__ */ En({
  __name: "NowPage",
  props: {
    revision: {},
    scenes: {},
    immersive: { type: Boolean },
    busy: { type: Boolean },
    progressText: {}
  },
  emits: ["run-update", "abort", "fill-input", "clear-reach", "undo-entity", "expand-scene"],
  setup(e, { emit: t }) {
    const n = e, s = t, i = /* @__PURE__ */ Se(!1), o = /* @__PURE__ */ Se([]), r = /* @__PURE__ */ Se(""), a = /* @__PURE__ */ Se(""), l = Pe(() => {
      var _;
      return ((_ = n.revision) == null ? void 0 : _.snapshot.last_round_highlights) ?? [];
    }), d = Pe(
      () => {
        var _;
        return (((_ = n.revision) == null ? void 0 : _.snapshot.entities) ?? []).filter((m) => m.kind === "npc" && m.status === "active");
      }
    ), u = Pe(
      () => d.value.filter(
        (_) => !!_.state.proactive_reach
      )
    ), c = Pe(
      () => {
        var _;
        return (((_ = n.revision) == null ? void 0 : _.snapshot.entities) ?? []).filter(
          (m) => m.kind === "npc" && m.state.changed_fields.length > 0
        );
      }
    ), h = Pe(
      () => n.immersive ? n.scenes.filter((_) => _.visibility === "public") : n.scenes
    );
    function y(_) {
      o.value.includes(_) ? o.value = o.value.filter((m) => m !== _) : o.value.length < 3 && (o.value = [...o.value, _]);
    }
    function v() {
      o.value.length < 2 || (s("expand-scene", {
        participantIds: [...o.value],
        location: r.value.trim() || "静处",
        premise: a.value.trim() || "私下聊起近况"
      }), i.value = !1, o.value = [], r.value = "", a.value = "");
    }
    return (_, m) => {
      var p;
      return P(), j("div", vy, [
        w("div", by, [
          w("div", null, [
            w("div", wy, [
              De(D(((p = e.revision) == null ? void 0 : p.story_time) || "尚未运行幕后推演") + " ", 1),
              e.revision ? (P(), j("span", $y, " · 第 " + D(e.revision.floor) + " 楼 (swipe " + D(e.revision.swipe_id) + ")", 1)) : ee("", !0)
            ]),
            e.progressText ? (P(), j("div", ky, D(e.progressText), 1)) : ee("", !0)
          ]),
          w("div", Sy, [
            d.value.length >= 2 ? (P(), j("button", {
              key: 0,
              class: "ew-btn",
              disabled: e.busy,
              onClick: m[0] || (m[0] = (f) => i.value = !i.value)
            }, " 展开这一幕 ", 8, xy)) : ee("", !0),
            e.busy ? (P(), j("button", {
              key: 1,
              class: "ew-btn ew-btn-danger",
              onClick: m[1] || (m[1] = (f) => s("abort"))
            }, "中断")) : ee("", !0),
            w("button", {
              class: "ew-btn ew-btn-primary",
              disabled: e.busy,
              onClick: m[2] || (m[2] = (f) => s("run-update"))
            }, D(e.busy ? "推演中…" : "立即推演本楼"), 9, Ey)
          ])
        ]),
        i.value ? (P(), j("div", Oy, [
          m[6] || (m[6] = w("h3", null, "按需触发 · 隔离幕间小剧场（选 2~3 人）", -1)),
          w("div", Cy, [
            (P(!0), j(ce, null, ze(d.value, (f) => (P(), j("button", {
              key: f.entity_id,
              class: Ve(["ew-btn", { "ew-btn-primary": o.value.includes(f.entity_id) }]),
              onClick: (x) => y(f.entity_id)
            }, D(f.name), 11, Ty))), 128))
          ]),
          w("div", Iy, [
            Qe(w("input", {
              "onUpdate:modelValue": m[3] || (m[3] = (f) => r.value = f),
              class: "ew-input",
              placeholder: "地点（如：医馆后院）"
            }, null, 512), [
              [ot, r.value]
            ]),
            Qe(w("input", {
              "onUpdate:modelValue": m[4] || (m[4] = (f) => a.value = f),
              class: "ew-input",
              placeholder: "缘由（如：对质旧账）"
            }, null, 512), [
              [ot, a.value]
            ])
          ]),
          w("div", Ay, [
            w("button", {
              class: "ew-btn ew-btn-primary",
              disabled: e.busy || o.value.length < 2,
              onClick: v
            }, " 开始实演 ", 8, Py),
            w("button", {
              class: "ew-btn",
              onClick: m[5] || (m[5] = (f) => i.value = !1)
            }, "取消")
          ])
        ])) : ee("", !0),
        l.value.length > 0 ? (P(), j("div", zy, [
          m[7] || (m[7] = w("h3", null, "此刻焦点", -1)),
          w("ul", My, [
            (P(!0), j(ce, null, ze(l.value, (f, x) => (P(), j("li", { key: x }, D(f), 1))), 128))
          ])
        ])) : ee("", !0),
        u.value.length > 0 ? (P(), j("div", jy, [
          m[8] || (m[8] = w("h3", null, "彼方来信", -1)),
          w("div", Ry, [
            (P(!0), j(ce, null, ze(u.value, (f) => (P(), j("div", {
              key: f.entity_id,
              class: "ew-letter"
            }, [
              w("div", Dy, [
                w("span", null, [
                  w("strong", null, D(f.name), 1),
                  w("span", Ny, D(f.state.proactive_reach.medium), 1),
                  f.state.proactive_reach.stage === "escalated" ? (P(), j("span", Zy, " 催促 ")) : ee("", !0)
                ]),
                w("div", Fy, [
                  w("button", {
                    class: "ew-btn",
                    onClick: (x) => s("fill-input", f.state.proactive_reach.message)
                  }, " 回复写进输入框 ", 8, Ly),
                  w("button", {
                    class: "ew-btn",
                    onClick: (x) => s("clear-reach", f.entity_id)
                  }, "清除", 8, Uy)
                ])
              ]),
              w("div", By, "“" + D(f.state.proactive_reach.message) + "”", 1)
            ]))), 128))
          ])
        ])) : ee("", !0),
        !e.immersive && c.value.length > 0 ? (P(), j("div", Ky, [
          m[9] || (m[9] = w("h3", null, "本轮人物变动（上帝视角）", -1)),
          w("div", Vy, [
            (P(!0), j(ce, null, ze(c.value, (f) => (P(), j("div", {
              key: f.entity_id,
              class: "ew-between"
            }, [
              w("div", null, [
                w("strong", null, D(f.name), 1),
                w("span", Jy, D(f.state.changed_fields.join("、")), 1)
              ]),
              w("button", {
                class: "ew-btn",
                disabled: e.busy,
                onClick: (x) => s("undo-entity", f.entity_id)
              }, "撤销此人", 8, Wy)
            ]))), 128))
          ])
        ])) : ee("", !0),
        w("div", Hy, [
          m[10] || (m[10] = w("h3", null, "幕后暗流手记与小剧场", -1)),
          h.value.length === 0 ? (P(), j("p", Gy, " 暂无幕后手记。完成一轮推演或点击「展开这一幕」后，这里会记录镜头之外发生了什么。 ")) : (P(), j("div", Yy, [
            (P(!0), j(ce, null, ze(h.value, (f) => (P(), j("article", {
              key: f.scene_id,
              class: "ew-card",
              style: { background: "var(--ew-panel)" }
            }, [
              w("div", Xy, [
                w("strong", null, D(f.title), 1),
                w("span", {
                  class: Ve(["ew-pill", f.kind !== "round_note" ? "is-accent" : ""])
                }, D(f.kind === "round_note" ? "暗流手记" : f.kind === "backstage_theater" ? "自动小剧场" : "按需小剧场"), 3)
              ]),
              f.turns && f.turns.length > 0 ? (P(), j("div", Qy, [
                (P(!0), j(ce, null, ze(f.turns, (x, F) => (P(), j("div", {
                  key: F,
                  class: "ew-turn-bubble"
                }, [
                  w("div", qy, D(x.speaker_name), 1),
                  w("div", ev, D(x.text), 1),
                  !e.immersive && x.private_reflection ? (P(), j("div", tv, " 内心：" + D(x.private_reflection), 1)) : ee("", !0)
                ]))), 128))
              ])) : (P(), j("p", nv, D(f.narrative_markdown), 1))
            ]))), 128))
          ]))
        ])
      ]);
    };
  }
}), iv = { class: "ew-page" }, ov = {
  key: 0,
  class: "ew-card ew-muted"
}, rv = {
  key: 1,
  class: "ew-grid"
}, av = {
  class: "ew-between",
  style: { "margin-bottom": "8px", "align-items": "flex-start" }
}, lv = { class: "ew-row" }, cv = {
  class: "ew-avatar-wrap",
  title: "点击更换头像"
}, uv = ["src", "alt"], dv = {
  key: 1,
  class: "ew-avatar ew-avatar-fallback"
}, fv = ["onChange"], hv = { class: "ew-muted" }, pv = {
  class: "ew-row",
  style: { "margin-bottom": "6px" }
}, mv = {
  key: 0,
  class: "ew-pill is-accent"
}, _v = {
  key: 1,
  class: "ew-pill"
}, gv = { style: { "font-size": "12px", display: "flex", "flex-direction": "column", gap: "4px" } }, yv = { key: 0 }, vv = {
  key: 0,
  style: { "margin-top": "8px" }
}, bv = {
  viewBox: "0 0 240 62",
  style: { width: "100%", height: "52px", background: "#14161e", "border-radius": "8px" }
}, wv = ["points", "stroke"], $v = {
  key: 1,
  class: "ew-voice"
}, kv = {
  key: 2,
  style: { "margin-top": "8px" }
}, Sv = {
  key: 3,
  style: { "margin-top": "8px" }
}, xv = {
  key: 4,
  class: "ew-row",
  style: { "margin-top": "10px", gap: "6px" }
}, Ev = ["onClick"], Ov = ["value", "onChange"], Cv = ["onClick"], Tv = ["onClick"], Iv = /* @__PURE__ */ En({
  __name: "CharactersPage",
  props: {
    revision: {},
    memories: {},
    immersive: { type: Boolean },
    physiologyEnabled: { type: Boolean }
  },
  emits: ["update-entity"],
  setup(e, { emit: t }) {
    const n = e, s = t, i = Pe(
      () => {
        var v;
        return (((v = n.revision) == null ? void 0 : v.snapshot.entities) ?? []).filter((_) => _.kind === "npc");
      }
    );
    function o(v) {
      var _;
      return (_ = n.revision) == null ? void 0 : _.snapshot.relations.find(
        (m) => m.from_id === v.entity_id && m.to_id === "PLAYER"
      );
    }
    function r(v) {
      const _ = o(v);
      if (!_) return "";
      if (v.romance_enabled && _.affection_stage) {
        const m = n.immersive ? "" : ` (${_.affection_value ?? 0})`;
        return `${_.formal_title ? _.formal_title + " · " : ""}${_.affection_stage}${m}`;
      }
      if (_.stance_stage) {
        const m = n.immersive ? "" : ` (${_.stance_value ?? 50})`;
        return `立场：${_.stance_stage}${m}`;
      }
      return "";
    }
    function a(v) {
      const _ = o(v);
      if (!_) return [];
      const m = v.romance_enabled ? "affection" : "stance";
      return _.history_points.filter((p) => p.axis === m).slice(-16);
    }
    function l(v) {
      return v.length === 0 ? "" : v.length === 1 ? `120,${60 - v[0].value / 100 * 50}` : v.map((_, m) => {
        const p = 10 + m / (v.length - 1) * 220, f = 55 - _.value / 100 * 46;
        return `${p.toFixed(1)},${f.toFixed(1)}`;
      }).join(" ");
    }
    function d(v) {
      var _;
      return (((_ = n.revision) == null ? void 0 : _.snapshot.threads) ?? []).filter((m) => !(m.owner_id !== v || m.status !== "active" && m.status !== "incubating" && m.status !== "converging" || n.immersive && m.visibility === "secret"));
    }
    function u(v) {
      return n.memories.filter((_) => _.kind === "reflection" && _.owner_ids.includes(v)).slice(-2);
    }
    function c(v) {
      const _ = v.physiology;
      return !n.physiologyEnabled || !(_ != null && _.applicable) || !_.phase || _.conception_day != null && _.awareness !== "已确认" && n.immersive ? "" : _.phase + (_.conception_day != null && _.awareness !== "已确认" ? `（本人${_.awareness}）` : "");
    }
    function h(v, _) {
      const p = v.locked_fields.includes(_) ? v.locked_fields.filter((f) => f !== _) : [...v.locked_fields, _];
      s("update-entity", v.entity_id, { locked_fields: p });
    }
    function y(v, _) {
      var f;
      const m = (f = _.target.files) == null ? void 0 : f[0];
      if (!m) return;
      const p = new FileReader();
      p.onload = () => {
        const x = new Image();
        x.onload = () => {
          const B = document.createElement("canvas");
          B.width = 96, B.height = 96;
          const k = B.getContext("2d");
          if (!k) return;
          const z = Math.min(x.width, x.height), L = (x.width - z) / 2, W = (x.height - z) / 2;
          k.drawImage(x, L, W, z, z, 0, 0, 96, 96), s("update-entity", v.entity_id, { avatar_ref: B.toDataURL("image/jpeg", 0.78) });
        }, x.src = String(p.result);
      }, p.readAsDataURL(m);
    }
    return (v, _) => (P(), j("div", iv, [
      i.value.length === 0 ? (P(), j("div", ov, " 还没有追踪任何人物。先在「此刻」页运行一轮推演，让 AI 自动识别重要角色。 ")) : (P(), j("div", rv, [
        (P(!0), j(ce, null, ze(i.value, (m) => (P(), j("article", {
          key: m.entity_id,
          class: "ew-card"
        }, [
          w("div", av, [
            w("div", lv, [
              w("label", cv, [
                m.avatar_ref ? (P(), j("img", {
                  key: 0,
                  src: m.avatar_ref,
                  class: "ew-avatar",
                  alt: m.name
                }, null, 8, uv)) : (P(), j("span", dv, D(m.name.slice(0, 1)), 1)),
                w("input", {
                  type: "file",
                  accept: "image/*",
                  style: { display: "none" },
                  onChange: (p) => y(m, p)
                }, null, 40, fv)
              ]),
              w("div", null, [
                w("strong", null, D(m.name), 1),
                w("div", hv, D(m.identity_anchor || "暂无身份锚点"), 1)
              ])
            ]),
            w("span", {
              class: Ve(["ew-pill", m.status === "active" ? "is-ok" : "is-warn"])
            }, D(m.status), 3)
          ]),
          w("div", pv, [
            r(m) ? (P(), j("span", mv, D(r(m)), 1)) : ee("", !0),
            c(m) ? (P(), j("span", _v, D(c(m)), 1)) : ee("", !0)
          ]),
          w("div", gv, [
            w("div", null, [
              _[0] || (_[0] = w("span", { class: "ew-muted" }, "位置：", -1)),
              De(D(m.state.location_detail || "未知"), 1)
            ]),
            w("div", null, [
              _[1] || (_[1] = w("span", { class: "ew-muted" }, "在做：", -1)),
              De(D(m.state.doing || "—"), 1)
            ]),
            w("div", null, [
              _[2] || (_[2] = w("span", { class: "ew-muted" }, "状态：", -1)),
              De(D(m.state.mood_state || "—"), 1)
            ]),
            m.state.next_intent ? (P(), j("div", yv, [
              _[3] || (_[3] = w("span", { class: "ew-muted" }, "打算：", -1)),
              De(D(m.state.next_intent), 1)
            ])) : ee("", !0)
          ]),
          a(m).length >= 2 ? (P(), j("div", vv, [
            (P(), j("svg", bv, [
              w("polyline", {
                points: l(a(m)),
                fill: "none",
                stroke: m.romance_enabled ? "#e88ba8" : "#e09153",
                "stroke-width": "2",
                "stroke-linecap": "round",
                "stroke-linejoin": "round"
              }, null, 8, wv)
            ]))
          ])) : ee("", !0),
          m.state.last_voice_snippet ? (P(), j("div", $v, " “" + D(m.state.last_voice_snippet) + "” ", 1)) : ee("", !0),
          d(m.entity_id).length > 0 ? (P(), j("div", kv, [
            _[4] || (_[4] = w("div", {
              class: "ew-muted",
              style: { "margin-bottom": "4px" }
            }, "未了推进项", -1)),
            (P(!0), j(ce, null, ze(d(m.entity_id), (p) => (P(), j("div", {
              key: p.thread_id,
              class: "ew-muted",
              style: { color: "var(--ew-text)", "margin-bottom": "2px" }
            }, " [" + D(p.kind === "promise" ? "承诺" : "暗线") + "] " + D(p.title) + "：" + D(p.content), 1))), 128))
          ])) : ee("", !0),
          !e.immersive && u(m.entity_id).length > 0 ? (P(), j("div", Sv, [
            _[5] || (_[5] = w("div", {
              class: "ew-muted",
              style: { "margin-bottom": "4px" }
            }, "信念结晶", -1)),
            (P(!0), j(ce, null, ze(u(m.entity_id), (p) => (P(), j("div", {
              key: p.memory_id,
              class: "ew-muted"
            }, " • " + D(p.summary), 1))), 128))
          ])) : ee("", !0),
          e.immersive ? ee("", !0) : (P(), j("div", xv, [
            w("button", {
              class: "ew-btn",
              style: { padding: "3px 8px" },
              onClick: (p) => s("update-entity", m.entity_id, { romance_enabled: !m.romance_enabled })
            }, D(m.romance_enabled ? "♥ 恋爱中" : "标记恋爱"), 9, Ev),
            m.romance_enabled ? (P(), j("select", {
              key: 0,
              class: "ew-select",
              style: { width: "72px", padding: "2px 6px" },
              value: m.romance_temperament || "常规",
              onChange: (p) => s("update-entity", m.entity_id, { romance_temperament: p.target.value })
            }, [..._[6] || (_[6] = [
              wd('<option value="内敛">内敛</option><option value="常规">常规</option><option value="外放">外放</option><option value="慢热">慢热</option><option value="病娇">病娇</option>', 5)
            ])], 40, Ov)) : ee("", !0),
            w("button", {
              class: "ew-btn",
              style: { padding: "3px 8px" },
              onClick: (p) => h(m, "doing")
            }, D(m.locked_fields.includes("doing") ? "🔒 做事" : "锁做事"), 9, Cv),
            w("button", {
              class: "ew-btn",
              style: { padding: "3px 8px" },
              onClick: (p) => s("update-entity", m.entity_id, { status: m.status === "active" ? "sleeping_manual" : "active" })
            }, D(m.status === "active" ? "休眠" : "唤醒"), 9, Tv)
          ]))
        ]))), 128))
      ]))
    ]));
  }
}), Av = { class: "ew-page" }, Pv = {
  key: 0,
  class: "ew-card"
}, zv = { class: "ew-grid" }, Mv = { class: "ew-between" }, jv = {
  class: "ew-muted",
  style: { "margin-top": "4px" }
}, Rv = { class: "ew-grid" }, Dv = { class: "ew-card" }, Nv = {
  key: 0,
  class: "ew-muted"
}, Zv = { class: "ew-muted" }, Fv = { class: "ew-card" }, Lv = {
  key: 0,
  class: "ew-muted"
}, Uv = { class: "ew-muted" }, Bv = {
  key: 0,
  class: "ew-muted"
}, Kv = { class: "ew-card" }, Vv = {
  key: 0,
  class: "ew-muted"
}, Jv = {
  class: "ew-pill",
  style: { "margin-right": "6px" }
}, Wv = {
  key: 0,
  class: "ew-muted"
}, Hv = {
  key: 1,
  class: "ew-card"
}, Gv = {
  class: "ew-pill",
  style: { "margin-right": "6px" }
}, Yv = {
  key: 0,
  class: "ew-muted"
}, Xv = /* @__PURE__ */ En({
  __name: "WorldPage",
  props: {
    revision: {},
    immersive: { type: Boolean }
  },
  setup(e) {
    const t = e, n = Pe(
      () => {
        var a;
        return (((a = t.revision) == null ? void 0 : a.snapshot.entities) ?? []).filter((l) => l.kind === "region");
      }
    ), s = Pe(
      () => {
        var a;
        return (((a = t.revision) == null ? void 0 : a.snapshot.entities) ?? []).filter((l) => l.kind === "faction");
      }
    ), i = Pe(
      () => {
        var a;
        return (((a = t.revision) == null ? void 0 : a.snapshot.metrics) ?? []).filter(
          (l) => !t.immersive || l.visibility === "public"
        );
      }
    ), o = Pe(
      () => {
        var a;
        return (((a = t.revision) == null ? void 0 : a.snapshot.rumors) ?? []).filter((l) => {
          var d, u;
          return t.immersive ? l.visibility !== "public" || l.status !== "ripe" ? !1 : l.channels.length === 0 || ((d = t.revision) == null ? void 0 : d.player_region_id) !== null && l.channels.includes(((u = t.revision) == null ? void 0 : u.player_region_id) ?? "") : !0;
        });
      }
    ), r = Pe(
      () => {
        var a;
        return (((a = t.revision) == null ? void 0 : a.snapshot.threads) ?? []).filter(
          (l) => (l.kind === "world_plot" || l.kind === "schedule") && (!t.immersive || l.visibility === "public")
        );
      }
    );
    return (a, l) => (P(), j("div", Av, [
      i.value.length > 0 ? (P(), j("div", Pv, [
        l[0] || (l[0] = w("h3", null, "宏观局势刻度（pressure / growth）", -1)),
        w("div", zv, [
          (P(!0), j(ce, null, ze(i.value, (d) => (P(), j("div", {
            key: d.metric_id,
            class: "ew-card",
            style: { background: "var(--ew-panel)" }
          }, [
            w("div", Mv, [
              w("strong", null, D(d.name), 1),
              w("span", {
                class: Ve(["ew-pill", d.kind === "pressure" ? "is-warn" : "is-ok"])
              }, D(d.kind) + " · " + D(d.value) + "/100 ", 3)
            ]),
            w("div", {
              class: Ve(["ew-bar", { "is-growth": d.kind === "growth" }])
            }, [
              w("i", {
                style: os({ width: `${d.value}%` })
              }, null, 4)
            ], 2),
            w("div", jv, D(d.rationale || d.trend), 1)
          ]))), 128))
        ])
      ])) : ee("", !0),
      w("div", Rv, [
        w("div", Dv, [
          w("h3", null, "地区（" + D(n.value.length) + "）", 1),
          n.value.length === 0 ? (P(), j("div", Nv, "暂无地区档案")) : ee("", !0),
          (P(!0), j(ce, null, ze(n.value, (d) => (P(), j("div", {
            key: d.entity_id,
            style: { "margin-bottom": "6px" }
          }, [
            w("strong", null, D(d.name), 1),
            w("div", Zv, D(d.identity_anchor), 1)
          ]))), 128))
        ]),
        w("div", Fv, [
          w("h3", null, "组织（" + D(s.value.length) + "）", 1),
          s.value.length === 0 ? (P(), j("div", Lv, "暂无组织档案")) : ee("", !0),
          (P(!0), j(ce, null, ze(s.value, (d) => (P(), j("div", {
            key: d.entity_id,
            style: { "margin-bottom": "8px" }
          }, [
            w("strong", null, D(d.name), 1),
            w("div", Uv, D(d.identity_anchor), 1),
            !e.immersive && (d.doctrine || d.leverage) ? (P(), j("div", Bv, " 底线：" + D(d.doctrine || "—") + " ｜ 筹码：" + D(d.leverage || "—"), 1)) : ee("", !0)
          ]))), 128))
        ])
      ]),
      w("div", Kv, [
        w("h3", null, "传闻流转（" + D(o.value.length) + "）", 1),
        o.value.length === 0 ? (P(), j("div", Vv, "暂无可见传闻")) : ee("", !0),
        (P(!0), j(ce, null, ze(o.value, (d) => (P(), j("div", {
          key: d.rumor_id,
          style: { "margin-bottom": "8px" }
        }, [
          w("span", Jv, D(d.status), 1),
          w("span", null, D(d.mutated_text), 1),
          !e.immersive && d.core_fact !== d.mutated_text ? (P(), j("div", Wv, " 真相内核：" + D(d.core_fact), 1)) : ee("", !0)
        ]))), 128))
      ]),
      r.value.length > 0 ? (P(), j("div", Hv, [
        l[1] || (l[1] = w("h3", null, "世界暗线与日程", -1)),
        (P(!0), j(ce, null, ze(r.value, (d) => (P(), j("div", {
          key: d.thread_id,
          style: { "margin-bottom": "6px" }
        }, [
          w("span", Gv, D(d.status), 1),
          w("strong", null, D(d.title), 1),
          De(" — " + D(d.content) + " ", 1),
          d.result ? (P(), j("span", Yv, "（结果：" + D(d.result) + "）", 1)) : ee("", !0)
        ]))), 128))
      ])) : ee("", !0)
    ]));
  }
}), Qv = { class: "ew-page" }, qv = { class: "ew-card" }, eb = {
  class: "ew-between",
  style: { "margin-bottom": "6px" }
}, tb = { class: "ew-muted" }, nb = {
  key: 0,
  class: "ew-muted"
}, sb = {
  key: 1,
  viewBox: "0 0 480 280",
  style: { width: "100%", "max-height": "280px", background: "#14161e", "border-radius": "10px" }
}, ib = ["x1", "y1", "x2", "y2"], ob = ["cx", "cy", "r", "fill"], rb = ["x", "y"], ab = {
  key: 0,
  class: "ew-card"
}, lb = {
  class: "ew-pill is-accent",
  style: { margin: "0 6px" }
}, cb = {
  class: "ew-muted",
  style: { "margin-left": "8px" }
}, ub = ["onClick"], db = { class: "ew-card" }, fb = {
  class: "ew-between",
  style: { "margin-bottom": "8px", "flex-wrap": "wrap" }
}, hb = { style: { margin: "0" } }, pb = { class: "ew-row" }, mb = {
  key: 0,
  value: "reflection"
}, _b = {
  key: 0,
  class: "ew-muted"
}, gb = {
  key: 1,
  style: { display: "flex", "flex-direction": "column", gap: "6px" }
}, yb = ["onClick"], vb = { class: "ew-between" }, bb = { class: "ew-row" }, wb = { class: "ew-pill" }, $b = {
  key: 0,
  class: "ew-pill is-warn"
}, kb = { class: "ew-muted" }, Sb = ["onClick"], xb = ["onClick"], Eb = { style: { "margin-top": "4px", "font-size": "12px" } }, Ob = {
  key: 0,
  class: "ew-muted",
  style: { "margin-top": "2px" }
}, Cb = /* @__PURE__ */ En({
  __name: "GraphMemoryPage",
  props: {
    revision: {},
    memories: {},
    immersive: { type: Boolean }
  },
  emits: ["toggle-memory", "toggle-disclosure-lock"],
  setup(e, { emit: t }) {
    const n = e, s = t, i = /* @__PURE__ */ Se(""), o = /* @__PURE__ */ Se("all"), r = /* @__PURE__ */ Se(null), a = Pe(
      () => {
        var m;
        return (((m = n.revision) == null ? void 0 : m.snapshot.entities) ?? []).filter((p) => p.kind === "npc");
      }
    ), l = Pe(
      () => n.memories.find((m) => m.memory_id === r.value) ?? null
    ), d = Pe(() => {
      const m = a.value, p = 240, f = 140, x = Math.min(105, Math.max(60, m.length * 16));
      return m.map((F, B) => {
        const k = Math.PI * 2 * B / Math.max(1, m.length) - Math.PI / 2, z = p + x * Math.cos(k), L = f + x * Math.sin(k);
        let W = "none";
        return l.value && (l.value.owner_ids.includes(F.entity_id) ? W = l.value.is_fallible ? "fallible" : "owner" : l.value.entity_ids.includes(F.entity_id) && (W = "mentioned")), { npc: F, x: z, y: L, highlight: W };
      });
    }), u = Pe(() => new Map(d.value.map((m) => [m.npc.entity_id, m]))), c = Pe(() => {
      var p;
      return (((p = n.revision) == null ? void 0 : p.snapshot.relations) ?? []).map((f) => {
        const x = u.value.get(f.from_id), F = u.value.get(f.to_id);
        return !x || !F ? null : { key: `${f.from_id}-${f.to_id}`, x1: x.x, y1: x.y, x2: F.x, y2: F.y, label: f.summary };
      }).filter((f) => !!f);
    }), h = Pe(() => {
      const m = i.value.trim().toLowerCase();
      return n.memories.filter((p) => n.immersive && p.kind === "reflection" || o.value !== "all" && p.kind !== o.value ? !1 : m ? p.summary.toLowerCase().includes(m) || p.source_detail.toLowerCase().includes(m) || p.concepts.some((f) => f.toLowerCase().includes(m)) : !0).slice().reverse();
    }), y = Pe(() => {
      var p, f;
      const m = ((p = n.revision) == null ? void 0 : p.story_order) ?? 0;
      return (((f = n.revision) == null ? void 0 : f.snapshot.disclosure_edges) ?? []).filter(
        (x) => !n.immersive || x.reveal_order <= m
      );
    });
    function v(m) {
      var p, f;
      return ((f = (p = n.revision) == null ? void 0 : p.snapshot.entities.find((x) => x.entity_id === m)) == null ? void 0 : f.name) ?? m;
    }
    function _(m) {
      return m === "owner" ? "#4cc38a" : m === "fallible" ? "#f0b44c" : m === "mentioned" ? "#e09153" : "#363b4d";
    }
    return (m, p) => (P(), j("div", Qv, [
      w("div", qv, [
        w("div", eb, [
          p[3] || (p[3] = w("h3", null, "关系与知情传播网", -1)),
          w("span", tb, D(l.value ? "绿=亲历/知情 · 黄=可能误会 · 橙=被提及" : "点击下方记忆可高亮谁知道 / 谁误会"), 1)
        ]),
        d.value.length === 0 ? (P(), j("div", nb, "暂无人物节点")) : (P(), j("svg", sb, [
          (P(!0), j(ce, null, ze(c.value, (f) => (P(), j("line", {
            key: f.key,
            x1: f.x1,
            y1: f.y1,
            x2: f.x2,
            y2: f.y2,
            stroke: "rgba(255,255,255,0.22)",
            "stroke-width": "1.5"
          }, null, 8, ib))), 128)),
          (P(!0), j(ce, null, ze(d.value, (f) => (P(), j("g", {
            key: f.npc.entity_id
          }, [
            w("circle", {
              cx: f.x,
              cy: f.y,
              r: f.highlight !== "none" ? 22 : 18,
              fill: _(f.highlight),
              stroke: "rgba(255,255,255,0.35)",
              "stroke-width": "1.2"
            }, null, 8, ob),
            w("text", {
              x: f.x,
              y: f.y + 4,
              "text-anchor": "middle",
              fill: "#f4f6fa",
              "font-size": "11",
              "font-weight": "600"
            }, D(f.npc.name.slice(0, 3)), 9, rb)
          ]))), 128))
        ]))
      ]),
      y.value.length > 0 ? (P(), j("div", ab, [
        p[4] || (p[4] = w("h3", null, "延迟揭晓边（disclosure_edges）", -1)),
        (P(!0), j(ce, null, ze(y.value, (f) => (P(), j("div", {
          key: f.edge_id,
          class: "ew-between",
          style: { "margin-bottom": "6px" }
        }, [
          w("span", null, [
            w("strong", null, D(v(f.subject_id)), 1),
            w("span", lb, D(f.relation), 1),
            w("strong", null, D(v(f.object_id)), 1),
            w("span", cb, "揭晓序 ≥ " + D(f.reveal_order), 1)
          ]),
          w("button", {
            class: "ew-btn",
            onClick: (x) => s("toggle-disclosure-lock", f.edge_id)
          }, D(f.locked ? "🔒 已锁" : "锁"), 9, ub)
        ]))), 128))
      ])) : ee("", !0),
      w("div", db, [
        w("div", fb, [
          w("h3", hb, "统一记忆库（" + D(h.value.length) + "）", 1),
          w("div", pb, [
            Qe(w("input", {
              "onUpdate:modelValue": p[0] || (p[0] = (f) => i.value = f),
              class: "ew-input",
              style: { width: "180px" },
              placeholder: "搜索记忆 / 来源…"
            }, null, 512), [
              [ot, i.value]
            ]),
            Qe(w("select", {
              "onUpdate:modelValue": p[1] || (p[1] = (f) => o.value = f),
              class: "ew-select",
              style: { width: "110px" }
            }, [
              p[5] || (p[5] = w("option", { value: "all" }, "全部类型", -1)),
              p[6] || (p[6] = w("option", { value: "episodic" }, "亲历", -1)),
              p[7] || (p[7] = w("option", { value: "rumor" }, "传闻", -1)),
              e.immersive ? ee("", !0) : (P(), j("option", mb, "信念结晶")),
              p[8] || (p[8] = w("option", { value: "pinned" }, "铭刻", -1))
            ], 512), [
              [nf, o.value]
            ])
          ])
        ]),
        h.value.length === 0 ? (P(), j("div", _b, "暂无匹配记忆")) : (P(), j("div", gb, [
          (P(!0), j(ce, null, ze(h.value, (f) => (P(), j("article", {
            key: f.memory_id,
            class: "ew-card",
            style: os({
              background: r.value === f.memory_id ? "var(--ew-accent-soft)" : "var(--ew-panel)",
              cursor: "pointer",
              padding: "8px 10px"
            }),
            onClick: (x) => r.value = r.value === f.memory_id ? null : f.memory_id
          }, [
            w("div", vb, [
              w("div", bb, [
                w("span", {
                  class: Ve(["ew-pill", f.pinned ? "is-accent" : ""])
                }, D(f.kind), 3),
                w("span", wb, D(f.source_type), 1),
                f.is_fallible ? (P(), j("span", $b, "偏见/流言")) : ee("", !0),
                w("span", kb, D(f.story_time), 1)
              ]),
              w("div", {
                class: "ew-row",
                onClick: p[2] || (p[2] = wl(() => {
                }, ["stop"]))
              }, [
                w("button", {
                  class: "ew-btn",
                  style: { padding: "2px 8px" },
                  onClick: (x) => s("toggle-memory", f.memory_id, { pinned: !f.pinned })
                }, D(f.pinned ? "★ 已铭刻" : "☆ 铭刻"), 9, Sb),
                e.immersive ? ee("", !0) : (P(), j("button", {
                  key: 0,
                  class: "ew-btn",
                  style: { padding: "2px 8px" },
                  onClick: (x) => s("toggle-memory", f.memory_id, { locked: !f.locked })
                }, D(f.locked ? "🔒" : "解锁"), 9, xb))
              ])
            ]),
            w("div", Eb, D(f.summary), 1),
            f.source_detail ? (P(), j("div", Ob, " 来源：" + D(f.source_detail), 1)) : ee("", !0)
          ], 12, yb))), 128))
        ]))
      ])
    ]));
  }
}), Tb = { class: "ew-page" }, Ib = { class: "ew-card" }, Ab = {
  class: "ew-grid",
  style: { "margin-bottom": "10px" }
}, Pb = { class: "ew-row" }, zb = { class: "ew-card" }, Mb = { class: "ew-between" }, jb = {
  key: 0,
  style: { "margin-top": "10px", display: "flex", "flex-direction": "column", gap: "10px" }
}, Rb = { class: "ew-grid" }, Db = { class: "ew-grid" }, Nb = {
  key: 0,
  class: "ew-card"
}, Zb = {
  class: "ew-row",
  style: { gap: "14px" }
}, Fb = { class: "ew-row" }, Lb = ["checked"], Ub = { class: "ew-row" }, Bb = ["checked"], Kb = { class: "ew-row" }, Vb = ["checked"], Jb = { class: "ew-row" }, Wb = ["checked"], Hb = { class: "ew-row" }, Gb = ["checked"], Yb = { class: "ew-row" }, Xb = ["checked"], Qb = { class: "ew-row" }, qb = ["value"], ew = {
  key: 1,
  class: "ew-card"
}, tw = {
  class: "ew-row",
  style: { "margin-bottom": "8px" }
}, nw = { class: "ew-muted" }, sw = {
  key: 0,
  class: "ew-progress"
}, iw = {
  class: "ew-row",
  style: { "margin-top": "6px" }
}, ow = { class: "ew-card" }, rw = {
  key: 0,
  class: "ew-muted",
  style: { margin: "0" }
}, aw = {
  key: 1,
  style: { display: "flex", "flex-direction": "column", gap: "10px" }
}, lw = {
  class: "ew-between",
  style: { cursor: "pointer" }
}, cw = {
  class: "ew-pill",
  style: { "margin-left": "6px" }
}, uw = { class: "ew-muted" }, dw = { style: { "margin-top": "8px", display: "flex", "flex-direction": "column", gap: "4px" } }, fw = { class: "ew-muted" }, hw = { key: 0 }, pw = {
  key: 0,
  style: { color: "var(--ew-warn)", "font-size": "12px" }
}, mw = {
  key: 1,
  style: { color: "var(--ew-danger)", "font-size": "12px" }
}, _w = /* @__PURE__ */ En({
  __name: "TraceSettingsPage",
  props: {
    chat: {},
    traces: {},
    llmConfig: {},
    memoryConfig: {},
    syncStatusText: {},
    syncConflict: {}
  },
  emits: ["save-llm", "save-memory-cfg", "save-switches", "sync-pull", "sync-push", "test-llm"],
  setup(e, { emit: t }) {
    var u, c, h, y, v, _;
    const n = e, s = t, i = /* @__PURE__ */ Yn({ ...n.llmConfig }), o = /* @__PURE__ */ Yn({
      embBaseUrl: ((u = n.memoryConfig.embedding) == null ? void 0 : u.baseUrl) ?? "",
      embApiKey: ((c = n.memoryConfig.embedding) == null ? void 0 : c.apiKey) ?? "",
      embModel: ((h = n.memoryConfig.embedding) == null ? void 0 : h.model) ?? "",
      decBaseUrl: ((y = n.memoryConfig.decisions) == null ? void 0 : y.baseUrl) ?? "",
      decKeysRaw: ((v = n.memoryConfig.decisions) == null ? void 0 : v.keysRaw) ?? "",
      decModel: ((_ = n.memoryConfig.decisions) == null ? void 0 : _.model) ?? ""
    }), r = /* @__PURE__ */ Se(!1);
    Ss(
      () => n.llmConfig,
      (m) => Object.assign(i, m),
      { deep: !0 }
    );
    function a() {
      s("save-memory-cfg", {
        embedding: o.embBaseUrl.trim() && o.embModel.trim() ? { baseUrl: o.embBaseUrl, apiKey: o.embApiKey, model: o.embModel } : void 0,
        decisions: o.decBaseUrl.trim() && o.decModel.trim() ? { baseUrl: o.decBaseUrl, keysRaw: o.decKeysRaw, model: o.decModel } : void 0
      });
    }
    function l(m) {
      const p = m.stage2_turns.reduce((x, F) => x + F.usage.prompt, 0), f = m.stage2_turns.reduce((x, F) => x + F.usage.cached, 0);
      return p ? `${Math.round(f / p * 100)}% (${f}/${p})` : "—";
    }
    function d(m, p) {
      n.chat && s("save-switches", { ...n.chat.switches, [m]: p });
    }
    return (m, p) => (P(), j("div", Tb, [
      w("div", Ib, [
        p[26] || (p[26] = w("h3", null, "主接口配置（OpenAI 兼容，推荐支持前缀缓存的模型）", -1)),
        w("div", Ab, [
          w("label", null, [
            p[23] || (p[23] = w("span", { class: "ew-muted" }, "Base URL", -1)),
            Qe(w("input", {
              "onUpdate:modelValue": p[0] || (p[0] = (f) => i.baseUrl = f),
              class: "ew-input",
              placeholder: "https://api.deepseek.com/v1"
            }, null, 512), [
              [ot, i.baseUrl]
            ])
          ]),
          w("label", null, [
            p[24] || (p[24] = w("span", { class: "ew-muted" }, "API Key", -1)),
            Qe(w("input", {
              "onUpdate:modelValue": p[1] || (p[1] = (f) => i.apiKey = f),
              type: "password",
              class: "ew-input",
              placeholder: "sk-..."
            }, null, 512), [
              [ot, i.apiKey]
            ])
          ]),
          w("label", null, [
            p[25] || (p[25] = w("span", { class: "ew-muted" }, "模型名", -1)),
            Qe(w("input", {
              "onUpdate:modelValue": p[2] || (p[2] = (f) => i.model = f),
              class: "ew-input",
              placeholder: "deepseek-chat"
            }, null, 512), [
              [ot, i.model]
            ])
          ])
        ]),
        w("div", Pb, [
          w("button", {
            class: "ew-btn ew-btn-primary",
            onClick: p[3] || (p[3] = (f) => s("save-llm", { ...i }))
          }, "保存主接口"),
          w("button", {
            class: "ew-btn",
            onClick: p[4] || (p[4] = (f) => s("test-llm", { ...i }))
          }, "测试连接")
        ])
      ]),
      w("div", zb, [
        w("div", Mb, [
          p[27] || (p[27] = w("h3", { style: { margin: "0" } }, "三路记忆增强接口（L2 Embedding / L3 Decisions，留空自动降级）", -1)),
          w("button", {
            class: "ew-btn",
            onClick: p[5] || (p[5] = (f) => r.value = !r.value)
          }, D(r.value ? "收起" : "展开配置"), 1)
        ]),
        r.value ? (P(), j("div", jb, [
          w("div", Rb, [
            w("label", null, [
              p[28] || (p[28] = w("span", { class: "ew-muted" }, "Embedding URL", -1)),
              Qe(w("input", {
                "onUpdate:modelValue": p[6] || (p[6] = (f) => o.embBaseUrl = f),
                class: "ew-input",
                placeholder: "https://api.siliconflow.cn/v1"
              }, null, 512), [
                [ot, o.embBaseUrl]
              ])
            ]),
            w("label", null, [
              p[29] || (p[29] = w("span", { class: "ew-muted" }, "Embedding Key", -1)),
              Qe(w("input", {
                "onUpdate:modelValue": p[7] || (p[7] = (f) => o.embApiKey = f),
                type: "password",
                class: "ew-input",
                placeholder: "sk-..."
              }, null, 512), [
                [ot, o.embApiKey]
              ])
            ]),
            w("label", null, [
              p[30] || (p[30] = w("span", { class: "ew-muted" }, "Embedding 模型", -1)),
              Qe(w("input", {
                "onUpdate:modelValue": p[8] || (p[8] = (f) => o.embModel = f),
                class: "ew-input",
                placeholder: "BAAI/bge-m3"
              }, null, 512), [
                [ot, o.embModel]
              ])
            ])
          ]),
          w("div", Db, [
            w("label", null, [
              p[31] || (p[31] = w("span", { class: "ew-muted" }, "Decisions URL", -1)),
              Qe(w("input", {
                "onUpdate:modelValue": p[9] || (p[9] = (f) => o.decBaseUrl = f),
                class: "ew-input",
                placeholder: "https://generativelanguage.googleapis.com"
              }, null, 512), [
                [ot, o.decBaseUrl]
              ])
            ]),
            w("label", null, [
              p[32] || (p[32] = w("span", { class: "ew-muted" }, "Decisions 模型", -1)),
              Qe(w("input", {
                "onUpdate:modelValue": p[10] || (p[10] = (f) => o.decModel = f),
                class: "ew-input",
                placeholder: "gemini-decision-1"
              }, null, 512), [
                [ot, o.decModel]
              ])
            ]),
            w("label", null, [
              p[33] || (p[33] = w("span", { class: "ew-muted" }, "Decisions Key 池（支持多行 / 逗号 / # 注释）", -1)),
              Qe(w("textarea", {
                "onUpdate:modelValue": p[11] || (p[11] = (f) => o.decKeysRaw = f),
                class: "ew-input",
                rows: "2",
                placeholder: `key1
key2`
              }, null, 512), [
                [ot, o.decKeysRaw]
              ])
            ])
          ]),
          w("div", null, [
            w("button", {
              class: "ew-btn ew-btn-primary",
              onClick: a
            }, "保存记忆增强配置")
          ])
        ])) : ee("", !0)
      ]),
      e.chat ? (P(), j("div", Nb, [
        p[41] || (p[41] = w("h3", null, "当前聊天开关", -1)),
        w("div", Zb, [
          w("label", Fb, [
            w("input", {
              type: "checkbox",
              checked: e.chat.switches.auto_update,
              onChange: p[12] || (p[12] = (f) => d("auto_update", f.target.checked))
            }, null, 40, Lb),
            p[34] || (p[34] = De(" 自动更新 ", -1))
          ]),
          w("label", Ub, [
            w("input", {
              type: "checkbox",
              checked: e.chat.switches.lag_one_floor,
              onChange: p[13] || (p[13] = (f) => d("lag_one_floor", f.target.checked))
            }, null, 40, Bb),
            p[35] || (p[35] = De(" 慢一步（N-1 层） ", -1))
          ]),
          w("label", Kb, [
            w("input", {
              type: "checkbox",
              checked: e.chat.switches.stance,
              onChange: p[14] || (p[14] = (f) => d("stance", f.target.checked))
            }, null, 40, Vb),
            p[36] || (p[36] = De(" 立场单轴 ", -1))
          ]),
          w("label", Jb, [
            w("input", {
              type: "checkbox",
              checked: e.chat.switches.faction_turn,
              onChange: p[15] || (p[15] = (f) => d("faction_turn", f.target.checked))
            }, null, 40, Wb),
            p[37] || (p[37] = De(" 势力博弈回合 ", -1))
          ]),
          w("label", Hb, [
            w("input", {
              type: "checkbox",
              checked: e.chat.switches.backstage_theater,
              onChange: p[16] || (p[16] = (f) => d("backstage_theater", f.target.checked))
            }, null, 40, Gb),
            p[38] || (p[38] = De(" 隔离双人小剧场（自动） ", -1))
          ]),
          w("label", Yb, [
            w("input", {
              type: "checkbox",
              checked: e.chat.switches.physiology,
              onChange: p[17] || (p[17] = (f) => d("physiology", f.target.checked))
            }, null, 40, Xb),
            p[39] || (p[39] = De(" 女性生理监测 ", -1))
          ]),
          w("label", Qb, [
            p[40] || (p[40] = w("span", { class: "ew-muted" }, "主脑上限", -1)),
            w("input", {
              type: "number",
              min: "2",
              max: "12",
              class: "ew-input",
              style: { width: "64px" },
              value: e.chat.switches.max_turns,
              onChange: p[18] || (p[18] = (f) => d("max_turns", Math.max(2, Math.min(12, Number(f.target.value) || 8))))
            }, null, 40, qb)
          ])
        ])
      ])) : ee("", !0),
      e.chat ? (P(), j("div", ew, [
        p[42] || (p[42] = w("h3", null, "ST Files 跨端增量同步", -1)),
        w("div", tw, [
          w("button", {
            class: "ew-btn",
            onClick: p[19] || (p[19] = (f) => s("sync-pull"))
          }, "从远端拉取"),
          w("button", {
            class: "ew-btn",
            onClick: p[20] || (p[20] = (f) => s("sync-push", !1))
          }, "推送到远端"),
          w("span", nw, D(e.syncStatusText || "未同步"), 1)
        ]),
        e.syncConflict ? (P(), j("div", sw, [
          De(" 检测到双端离线分叉（本地 " + D(e.syncConflict.local_head) + " / 远端 " + D(e.syncConflict.remote_head) + "），已阻止静默覆盖： ", 1),
          w("div", iw, [
            w("button", {
              class: "ew-btn",
              onClick: p[21] || (p[21] = (f) => s("sync-pull"))
            }, "以远端为准"),
            w("button", {
              class: "ew-btn ew-btn-danger",
              onClick: p[22] || (p[22] = (f) => s("sync-push", !0))
            }, "强制覆盖远端")
          ])
        ])) : ee("", !0)
      ])) : ee("", !0),
      w("div", ow, [
        w("h3", null, "Agent 推演轨迹（最近 " + D(e.traces.length) + " 条）", 1),
        e.traces.length === 0 ? (P(), j("p", rw, "暂无运行记录。")) : (P(), j("div", aw, [
          (P(!0), j(ce, null, ze(e.traces, (f) => (P(), j("details", {
            key: f.run_id,
            class: "ew-card",
            style: { background: "var(--ew-panel)" }
          }, [
            w("summary", lw, [
              w("span", null, [
                De(" 第 " + D(f.floor) + " 楼 · " + D(f.duration_ms) + "ms · Stage 2 " + D(f.stage2_turns.length) + " 轮 ", 1),
                w("span", cw, D(f.memory_mode), 1)
              ]),
              w("span", uw, "缓存命中：" + D(l(f)), 1)
            ]),
            w("div", dw, [
              w("div", fw, " Stage 1 token: prompt=" + D(f.stage1_usage.prompt) + ", completion=" + D(f.stage1_usage.completion), 1),
              (P(!0), j(ce, null, ze(f.stage2_turns, (x) => (P(), j("div", {
                key: x.turn,
                class: "ew-muted"
              }, [
                De(" T" + D(x.turn) + " [" + D(x.kind) + "] " + D(x.llm_ms) + "ms · cached=" + D(x.usage.cached) + "/" + D(x.usage.prompt) + " ", 1),
                x.calls.length ? (P(), j("span", hw, " → " + D(x.calls.map((F) => `${F.name}(${F.summary})`).join(" · ")), 1)) : ee("", !0)
              ]))), 128)),
              f.degrade_reasons.length ? (P(), j("div", pw, " 降级：" + D(f.degrade_reasons.join("；")), 1)) : ee("", !0),
              f.error ? (P(), j("div", mw, " 错误：" + D(f.error), 1)) : ee("", !0)
            ])
          ]))), 128))
        ]))
      ])
    ]));
  }
}), gw = {
  key: 0,
  class: "ew-orb-dot"
}, yw = {
  class: "ew-shell",
  role: "dialog",
  "aria-label": "彼方世界工作台"
}, vw = { class: "ew-header" }, bw = { class: "ew-head-actions" }, ww = {
  class: "ew-nav",
  "aria-label": "主导航"
}, $w = { class: "ew-main" }, kw = /* @__PURE__ */ En({
  __name: "App",
  props: {
    engine: {}
  },
  setup(e) {
    const t = e, n = /* @__PURE__ */ Se(!1), s = /* @__PURE__ */ Se("now"), i = /* @__PURE__ */ Se(!0), o = /* @__PURE__ */ Se(!1), r = /* @__PURE__ */ Se(""), a = /* @__PURE__ */ Se(Ec()), l = /* @__PURE__ */ Se(Oc()), d = /* @__PURE__ */ Se(""), u = /* @__PURE__ */ Se(null), c = /* @__PURE__ */ Se(null), h = /* @__PURE__ */ Se(null), y = /* @__PURE__ */ Se([]), v = /* @__PURE__ */ Se([]), _ = /* @__PURE__ */ Se([]);
    let m = null;
    const p = uy(), f = Pe(
      () => {
        var Z;
        return (((Z = h.value) == null ? void 0 : Z.snapshot.entities) ?? []).some(
          (A) => A.kind === "npc" && A.status === "active" && !!A.state.proactive_reach
        );
      }
    );
    async function x() {
      const Z = Bt();
      if (!Z) return;
      const A = await t.engine.ensureChat(Z.chatId, Z.title);
      c.value = A;
      const $e = await t.engine.repo.listRevisions(Z.chatId), me = A.head_rev_id ? $e.find((Te) => Te.rev_id === A.head_rev_id) ?? null : null;
      if (h.value = me, me) {
        const Te = vn($e, me.rev_id);
        y.value = await t.engine.repo.listMemories(Z.chatId, {
          revIds: Te,
          maxRevealOrder: me.story_order
        });
      } else
        y.value = [];
      v.value = await t.engine.repo.listScenes(Z.chatId, void 0, 25), _.value = await t.engine.repo.listRunTraces(Z.chatId, 25);
    }
    async function F(Z = !0) {
      if (o.value) return;
      const A = Bt();
      if (!A || A.messages.length === 0) return;
      const $e = await t.engine.ensureChat(A.chatId, A.title);
      if (!Z && !$e.switches.auto_update) return;
      if (!a.value.baseUrl.trim() || !a.value.model.trim()) {
        r.value = "请先在「轨迹与设置」填写主接口地址与模型名", s.value = "trace";
        return;
      }
      const me = A.messages.filter((Ee) => !Ee.isUser), Te = !Z && $e.switches.lag_one_floor ? me.slice(0, -1) : me, de = Te[Te.length - 1];
      if (!de) return;
      const ve = [...A.messages].reverse().find((Ee) => Ee.isUser && Ee.floor < de.floor);
      o.value = !0, r.value = "正在准备推演…", m = new AbortController(), t.engine.setLlmCaller(jn(a.value)), t.engine.setMemoryConfig(l.value);
      try {
        await t.engine.runRound({
          chatId: A.chatId,
          floor: de.floor,
          swipeId: de.swipeId,
          latestReply: de.text,
          userInput: (ve == null ? void 0 : ve.text) ?? "",
          signal: m.signal,
          onProgress: (Ee) => {
            r.value = Ee;
          }
        }), r.value = "本轮推演已完成", await x();
      } catch (Ee) {
        r.value = `推演失败：${Ee instanceof Error ? Ee.message : String(Ee)}`;
      } finally {
        o.value = !1, m = null;
      }
    }
    async function B(Z) {
      if (!(!c.value || o.value)) {
        o.value = !0, r.value = "正在实演隔离幕间小剧场…", t.engine.setLlmCaller(jn(a.value));
        try {
          await t.engine.expandSceneOnDemand({
            chatId: c.value.chat_id,
            participantIds: Z.participantIds,
            location: Z.location,
            premise: Z.premise
          }), r.value = "幕间小剧场已生成", await x();
        } catch (A) {
          r.value = `小剧场失败：${A instanceof Error ? A.message : String(A)}`;
        } finally {
          o.value = !1;
        }
      }
    }
    function k(Z) {
      a.value = Z, py(Z), t.engine.setLlmCaller(jn(Z)), r.value = "主接口配置已保存";
    }
    function z(Z) {
      l.value = Z, my(Z), t.engine.setMemoryConfig(Z), r.value = "记忆增强配置已保存";
    }
    async function L(Z) {
      try {
        await jn(Z)({
          messages: [{ role: "user", content: "回复OK" }],
          maxTokens: 8
        }), r.value = "连接测试成功";
      } catch (A) {
        r.value = `连接测试失败：${A instanceof Error ? A.message : String(A)}`;
      }
    }
    async function W(Z) {
      if (!c.value) return;
      const A = { ...c.value, switches: Z, updated_at: Date.now() };
      await t.engine.repo.saveChat(A), c.value = A;
    }
    async function ne(Z, A) {
      c.value && (await t.engine.updateEntityPatch(c.value.chat_id, Z, A), await x());
    }
    async function ue(Z, A) {
      c.value && (await t.engine.toggleMemoryFlag(c.value.chat_id, Z, A), await x());
    }
    async function ie(Z) {
      c.value && (await t.engine.toggleDisclosureLock(c.value.chat_id, Z), await x());
    }
    async function we() {
      if (c.value)
        try {
          const Z = await dy(t.engine.repo, p, c.value.chat_id);
          u.value = null, d.value = Z.status === "noop" ? "已是最新" : `已拉取 ${Z.status === "synced" ? Z.files_count : 0} 个文件`, await x();
        } catch (Z) {
          d.value = `拉取失败：${Z instanceof Error ? Z.message : String(Z)}`;
        }
    }
    async function st(Z = !1) {
      if (c.value)
        try {
          const A = await fy(t.engine.repo, p, c.value.chat_id, { force: Z });
          if (A.status === "conflict") {
            u.value = { local_head: A.local_head, remote_head: A.remote_head }, d.value = "检测到冲突";
            return;
          }
          u.value = null, d.value = A.status === "noop" ? "无可推送内容" : `已推送 ${A.files_count} 个文件`;
        } catch (A) {
          d.value = `推送失败：${A instanceof Error ? A.message : String(A)}`;
        }
    }
    async function oe(Z) {
      c.value && (await t.engine.undoEntityInHead(c.value.chat_id, Z), await x());
    }
    async function se(Z) {
      c.value && (await t.engine.clearProactiveReach(c.value.chat_id, Z), await x());
    }
    return Ga(() => {
      x(), yy({
        onMessageReceived: () => void F(!1),
        onMessageDeleted: async (Z) => {
          const A = Bt();
          A && (await t.engine.rollbackFloorDelete(A.chatId, Z), await x());
        },
        onMessageSwiped: async (Z, A) => {
          const $e = Bt();
          $e && (await t.engine.switchSwipe($e.chatId, Z, A), await x());
        },
        onChatChanged: () => void x()
      });
    }), (Z, A) => {
      var $e;
      return P(), j(ce, null, [
        w("button", {
          type: "button",
          class: Ve(["ew-orb", { "is-busy": o.value }]),
          title: "打开彼方世界工作台",
          onClick: A[0] || (A[0] = (me) => n.value = !n.value)
        }, [
          A[11] || (A[11] = De(" 彼方 ", -1)),
          f.value ? (P(), j("span", gw)) : ee("", !0)
        ], 2),
        n.value ? (P(), j("div", {
          key: 0,
          class: "ew-overlay",
          onClick: A[10] || (A[10] = wl((me) => n.value = !1, ["self"]))
        }, [
          w("section", yw, [
            w("header", vw, [
              A[12] || (A[12] = w("div", { class: "ew-brand" }, [
                w("strong", null, "彼方世界"),
                w("span", null, "ElsewhereWorld")
              ], -1)),
              w("div", bw, [
                w("button", {
                  type: "button",
                  class: "ew-btn",
                  onClick: A[1] || (A[1] = (me) => i.value = !i.value)
                }, D(i.value ? "沉浸见闻" : "上帝视角"), 1),
                w("button", {
                  type: "button",
                  class: "ew-btn",
                  onClick: A[2] || (A[2] = (me) => n.value = !1)
                }, "收起")
              ])
            ]),
            w("nav", ww, [
              w("button", {
                class: Ve(["ew-nav-btn", { "is-active": s.value === "now" }]),
                onClick: A[3] || (A[3] = (me) => s.value = "now")
              }, " 此刻 ", 2),
              w("button", {
                class: Ve(["ew-nav-btn", { "is-active": s.value === "characters" }]),
                onClick: A[4] || (A[4] = (me) => s.value = "characters")
              }, " 人物 ", 2),
              w("button", {
                class: Ve(["ew-nav-btn", { "is-active": s.value === "world" }]),
                onClick: A[5] || (A[5] = (me) => s.value = "world")
              }, " 世界 ", 2),
              w("button", {
                class: Ve(["ew-nav-btn", { "is-active": s.value === "graph" }]),
                onClick: A[6] || (A[6] = (me) => s.value = "graph")
              }, " 关系与记忆 ", 2),
              w("button", {
                class: Ve(["ew-nav-btn", { "is-active": s.value === "trace" }]),
                onClick: A[7] || (A[7] = (me) => s.value = "trace")
              }, " 轨迹与设置 ", 2)
            ]),
            w("main", $w, [
              s.value === "now" ? (P(), gn(sv, {
                key: 0,
                revision: h.value,
                scenes: v.value,
                immersive: i.value,
                busy: o.value,
                "progress-text": r.value,
                onRunUpdate: A[8] || (A[8] = (me) => F(!0)),
                onAbort: A[9] || (A[9] = (me) => {
                  var Te;
                  return (Te = Ai(m)) == null ? void 0 : Te.abort();
                }),
                onFillInput: Ai(_y),
                onClearReach: se,
                onUndoEntity: oe,
                onExpandScene: B
              }, null, 8, ["revision", "scenes", "immersive", "busy", "progress-text", "onFillInput"])) : s.value === "characters" ? (P(), gn(Iv, {
                key: 1,
                revision: h.value,
                memories: y.value,
                immersive: i.value,
                "physiology-enabled": !!(($e = c.value) != null && $e.switches.physiology),
                onUpdateEntity: ne
              }, null, 8, ["revision", "memories", "immersive", "physiology-enabled"])) : s.value === "world" ? (P(), gn(Xv, {
                key: 2,
                revision: h.value,
                immersive: i.value
              }, null, 8, ["revision", "immersive"])) : s.value === "graph" ? (P(), gn(Cb, {
                key: 3,
                revision: h.value,
                memories: y.value,
                immersive: i.value,
                onToggleMemory: ue,
                onToggleDisclosureLock: ie
              }, null, 8, ["revision", "memories", "immersive"])) : (P(), gn(_w, {
                key: 4,
                chat: c.value,
                traces: _.value,
                "llm-config": a.value,
                "memory-config": l.value,
                "sync-status-text": d.value,
                "sync-conflict": u.value,
                onSaveLlm: k,
                onSaveMemoryCfg: z,
                onSaveSwitches: W,
                onSyncPull: we,
                onSyncPush: st,
                onTestLlm: L
              }, null, 8, ["chat", "traces", "llm-config", "memory-config", "sync-status-text", "sync-conflict"]))
            ])
          ])
        ])) : ee("", !0)
      ], 64);
    };
  }
}), Sw = "elsewhere_world_db", xw = 1;
function Ge(e) {
  return new Promise((t, n) => {
    e.onsuccess = () => t(e.result), e.onerror = () => n(e.error ?? new Error("IndexedDB request failed"));
  });
}
function tn(e) {
  return new Promise((t, n) => {
    e.oncomplete = () => t(), e.onerror = () => n(e.error ?? new Error("IndexedDB transaction failed")), e.onabort = () => n(e.error ?? new Error("IndexedDB transaction aborted"));
  });
}
class Ew {
  constructor(t = Sw) {
    it(this, "dbPromise", null);
    this.dbName = t;
  }
  open() {
    return this.dbPromise ? this.dbPromise : (this.dbPromise = new Promise((t, n) => {
      const s = indexedDB.open(this.dbName, xw);
      s.onupgradeneeded = () => {
        const i = s.result;
        if (i.objectStoreNames.contains("chats") || i.createObjectStore("chats", { keyPath: "chat_id" }).createIndex("updated_at", "updated_at"), !i.objectStoreNames.contains("revisions")) {
          const o = i.createObjectStore("revisions", { keyPath: "rev_id" });
          o.createIndex("chat_id", "chat_id"), o.createIndex("chat_floor_swipe", ["chat_id", "floor", "swipe_id"]), o.createIndex("parent_rev_id", "parent_rev_id");
        }
        if (!i.objectStoreNames.contains("memories")) {
          const o = i.createObjectStore("memories", { keyPath: "memory_id" });
          o.createIndex("chat_id", "chat_id"), o.createIndex("chat_kind", ["chat_id", "kind"]), o.createIndex("chat_reveal", ["chat_id", "reveal_order"]), o.createIndex("chat_rev", ["chat_id", "created_rev_id"]), o.createIndex("content_hash", "content_hash");
        }
        if (!i.objectStoreNames.contains("memory_vectors")) {
          const o = i.createObjectStore("memory_vectors", {
            keyPath: ["memory_id", "model"]
          });
          o.createIndex("chat_model", ["chat_id", "model"]), o.createIndex("content_hash", "content_hash");
        }
        if (!i.objectStoreNames.contains("scenes")) {
          const o = i.createObjectStore("scenes", { keyPath: "scene_id" });
          o.createIndex("chat_rev", ["chat_id", "rev_id"]), o.createIndex("chat_kind", ["chat_id", "kind"]), o.createIndex("chat_created", ["chat_id", "created_at"]);
        }
        if (!i.objectStoreNames.contains("run_traces")) {
          const o = i.createObjectStore("run_traces", { keyPath: "run_id" });
          o.createIndex("chat_id", "chat_id"), o.createIndex("chat_created", ["chat_id", "created_at"]);
        }
      }, s.onsuccess = () => t(s.result), s.onerror = () => n(s.error ?? new Error("Failed to open IndexedDB"));
    }), this.dbPromise);
  }
  async close() {
    if (!this.dbPromise) return;
    (await this.dbPromise).close(), this.dbPromise = null;
  }
  async getChat(t) {
    const s = (await this.open()).transaction("chats", "readonly");
    return await Ge(s.objectStore("chats").get(t)) ?? null;
  }
  async saveChat(t) {
    const s = (await this.open()).transaction("chats", "readwrite");
    s.objectStore("chats").put(structuredClone(t)), await tn(s);
  }
  async getRevision(t) {
    const s = (await this.open()).transaction("revisions", "readonly");
    return await Ge(s.objectStore("revisions").get(t)) ?? null;
  }
  async findRevisionByFloorSwipe(t, n, s) {
    const o = (await this.open()).transaction("revisions", "readonly"), r = await Ge(
      o.objectStore("revisions").index("chat_floor_swipe").getAll([t, n, s])
    );
    return r.length ? (r.sort((a, l) => l.created_at - a.created_at), r[0]) : null;
  }
  async listRevisions(t) {
    const s = (await this.open()).transaction("revisions", "readonly");
    return (await Ge(
      s.objectStore("revisions").index("chat_id").getAll(t)
    )).sort((o, r) => o.floor - r.floor || o.created_at - r.created_at);
  }
  async saveRevision(t, n = !0) {
    const i = (await this.open()).transaction(["revisions", "chats"], "readwrite");
    if (i.objectStore("revisions").put(structuredClone(t)), n) {
      const o = i.objectStore("chats"), r = await Ge(o.get(t.chat_id));
      r && (r.head_rev_id = t.rev_id, r.updated_at = Date.now(), o.put(r));
    }
    await tn(i);
  }
  async listMemories(t, n) {
    const i = (await this.open()).transaction("memories", "readonly");
    return (await Ge(
      i.objectStore("memories").index("chat_id").getAll(t)
    )).filter((r) => !(n != null && n.revIds && !n.revIds.has(r.created_rev_id) || (n == null ? void 0 : n.maxRevealOrder) !== void 0 && r.reveal_order > n.maxRevealOrder)).sort((r, a) => r.created_at - a.created_at);
  }
  async upsertMemories(t) {
    if (!t.length) return;
    const s = (await this.open()).transaction("memories", "readwrite"), i = s.objectStore("memories");
    for (const o of t)
      i.put(structuredClone(o));
    await tn(s);
  }
  async getVectorsByModel(t, n) {
    const i = (await this.open()).transaction("memory_vectors", "readonly");
    return await Ge(
      i.objectStore("memory_vectors").index("chat_model").getAll([t, n])
    );
  }
  async upsertVectors(t) {
    if (!t.length) return;
    const s = (await this.open()).transaction("memory_vectors", "readwrite"), i = s.objectStore("memory_vectors");
    for (const o of t)
      i.put(structuredClone(o));
    await tn(s);
  }
  async saveScene(t) {
    const s = (await this.open()).transaction("scenes", "readwrite");
    s.objectStore("scenes").put(structuredClone(t)), await tn(s);
  }
  async listScenes(t, n, s) {
    const r = (await this.open()).transaction("scenes", "readonly").objectStore("scenes");
    let a;
    if (n !== void 0)
      a = await Ge(r.index("chat_rev").getAll([t, n]));
    else {
      const l = IDBKeyRange.bound([t, 0], [t, Number.MAX_SAFE_INTEGER]);
      a = await Ge(r.index("chat_created").getAll(l));
    }
    return a.sort((l, d) => d.created_at - l.created_at), s ? a.slice(0, s) : a;
  }
  async saveRunTrace(t) {
    const s = (await this.open()).transaction("run_traces", "readwrite"), i = s.objectStore("run_traces");
    i.put(structuredClone(t));
    const o = await Ge(i.index("chat_id").getAll(t.chat_id));
    o.sort((r, a) => a.created_at - r.created_at);
    for (const r of o.slice(ar))
      i.delete(r.run_id);
    await tn(s);
  }
  async listRunTraces(t, n = ar) {
    const i = (await this.open()).transaction("run_traces", "readonly");
    return (await Ge(
      i.objectStore("run_traces").index("chat_id").getAll(t)
    )).sort((r, a) => a.created_at - r.created_at).slice(0, n);
  }
  async gcOrphans(t, n) {
    const i = (await this.open()).transaction(["revisions", "memories", "memory_vectors", "scenes"], "readwrite"), o = i.objectStore("revisions"), r = await Ge(o.index("chat_id").getAll(t));
    for (const y of r)
      n.has(y.rev_id) || o.delete(y.rev_id);
    const a = i.objectStore("memories"), l = await Ge(a.index("chat_id").getAll(t)), d = /* @__PURE__ */ new Set();
    for (const y of l)
      !n.has(y.created_rev_id) && !y.pinned && (a.delete(y.memory_id), d.add(y.memory_id));
    if (d.size > 0) {
      const v = i.objectStore("memory_vectors").openCursor();
      await new Promise((_, m) => {
        v.onsuccess = () => {
          const p = v.result;
          if (!p) return _();
          const f = p.value;
          f.chat_id === t && d.has(f.memory_id) && p.delete(), p.continue();
        }, v.onerror = () => m(v.error ?? new Error("GC cursor failed"));
      });
    }
    const u = i.objectStore("scenes"), c = IDBKeyRange.bound([t, 0], [t, Number.MAX_SAFE_INTEGER]), h = await Ge(
      u.index("chat_created").getAll(c)
    );
    for (const y of h)
      n.has(y.rev_id) || u.delete(y.scene_id);
    await tn(i);
  }
}
const Si = [
  { name: "对立", min: 0 },
  { name: "提防", min: 17 },
  { name: "路人", min: 34 },
  { name: "相熟", min: 51 },
  { name: "交好", min: 68 },
  { name: "亲近", min: 84 }
], Wr = { 微: 2, 小: 4, 中: 6, 大: 9 }, Ow = 10, Cw = 16, xi = 15, Hr = 34, Gr = 2, bn = (e) => Math.max(0, Math.min(100, Math.round(e * 10) / 10));
function Yr(e, t) {
  for (let n = t.length - 1; n >= 0; n--)
    if (e >= t[n].min) return t[n].name;
  return t[0].name;
}
function Bs(e, t, n, s) {
  const i = bn(e), o = n.findIndex((d) => d.name === t);
  if (o < 0) return Yr(i, n);
  const r = n[o].min, a = o + 1 < n.length ? n[o + 1].min - 0.1 : 100, l = s ? a : a + Gr;
  return i >= r - Gr && i <= l ? n[o].name : Yr(i, n);
}
function Tw(e, t) {
  const n = t.findIndex((i) => i.name === e);
  if (n < 0) return null;
  const s = n + 1 < t.length ? t[n + 1].min - 0.1 : 100;
  return Math.floor((t[n].min + s) / 2);
}
function Cc(e, t, n) {
  let s = e.find((i) => i.from_id === t && i.to_id === n);
  return s || (s = { from_id: t, to_id: n, summary: "", tags: [], history_points: [] }, e.push(s)), s;
}
function Hi(e, t, n, s, i, o) {
  e.history_points.push({
    rev_id: o.revId,
    floor: o.floor,
    story_time: o.storyTime,
    axis: t,
    value: n,
    stage_label: s,
    reason: i.slice(0, 80)
  }), e.history_points.length > 60 && e.history_points.splice(0, e.history_points.length - 60);
}
function Iw(e, t, n, s) {
  const i = [], o = new Map(t.map((a) => [a.name, a])), r = /* @__PURE__ */ new Map();
  for (const a of n) {
    const l = r.get(a.entity_name) ?? [];
    l.push(a), r.set(a.entity_name, l);
  }
  for (const [a, l] of r) {
    const d = o.get(a);
    if (!d || d.kind !== "npc" || d.status === "deceased" || d.romance_enabled)
      continue;
    const u = Cc(e, d.entity_id, "PLAYER");
    let c = u.stance_value, h = !1;
    const y = [], v = l.find((p) => p.kind === "init" && p.init_stage);
    if (v && c === void 0 && v.init_stage) {
      const p = Tw(v.init_stage, Si);
      p !== null && (c = p, h = !0, y.push(`开局(${v.init_stage})`));
    }
    let _ = 0, m = 0;
    for (const p of l) {
      if (p.kind !== "shift" || !p.direction || !p.strength) continue;
      const f = Object.hasOwn(Wr, p.strength) ? Wr[p.strength] : 0;
      f && (p.direction === "拉近" ? _ += f : m += f, p.evidence.trim() && y.push(p.evidence.trim().slice(0, 36)));
    }
    if (_ > 0 || m > 0) {
      const p = c ?? 50, f = s.storyDay !== null ? String(s.storyDay) : s.storyTime.slice(0, 10), x = u.stance_daily_key === f ? u.stance_daily_gain ?? 0 : 0, F = Math.min(
        _,
        Ow,
        Math.max(0, Cw - x)
      );
      c = bn(p + F - m), u.stance_daily_key = f, u.stance_daily_gain = x + F, u.last_interaction_day = s.storyDay ?? u.last_interaction_day, h = !0;
    }
    if (h && c !== void 0) {
      u.stance_value = c, u.stance_stage = Bs(c, u.stance_stage, Si, !0);
      const p = y.join("；") || "互动变化";
      Hi(u, "stance", c, u.stance_stage, p, s), i.push(`${a}立场→${u.stance_stage}`);
    }
  }
  if (s.storyDay !== null)
    for (const a of t) {
      if (a.kind !== "npc" || a.status !== "active" || a.romance_enabled) continue;
      const l = e.find((u) => u.from_id === a.entity_id && u.to_id === "PLAYER");
      if (!l || l.stance_value === void 0 || l.last_interaction_day == null) continue;
      const d = s.storyDay - l.last_interaction_day;
      if (d > xi && l.stance_value > Hr) {
        const u = Math.min(l.stance_value - Hr, d - xi);
        l.stance_value = bn(l.stance_value - u), l.stance_stage = Bs(
          l.stance_value,
          l.stance_stage,
          Si,
          !0
        ), l.last_interaction_day = s.storyDay - xi;
      }
    }
  return i;
}
const Xr = [
  { name: "陌生", min: 0 },
  { name: "认识", min: 16 },
  { name: "熟悉", min: 31 },
  { name: "朋友", min: 51 },
  { name: "暧昧", min: 71 },
  { name: "倾心", min: 86 },
  { name: "挚爱", min: 96 }
], Qr = [
  { name: "无感", min: 0 },
  { name: "有性趣", min: 21 },
  { name: "想要", min: 46 },
  { name: "饥渴", min: 76 }
], Aw = {
  内敛: { sens: 0.7, sticky: 0.9 },
  常规: { sens: 1, sticky: 1 },
  外放: { sens: 1.4, sticky: 1 },
  慢热: { sens: 0.6, sticky: 0.6 },
  病娇: { sens: 1.6, sticky: 0.2 }
}, qr = { 微: 0.5, 小: 1.5, 中: 3, 大: 6 }, ea = { 微: 1, 小: 3, 中: 6, 大: 12 }, ta = {
  性行为: { 微: 15, 小: 22, 中: 28, 大: 35 },
  自慰: { 微: 5, 小: 8, 中: 12, 大: 18 },
  冷静收场: { 微: 5, 小: 10, 中: 15, 大: 20 }
}, Pw = /* @__PURE__ */ new Set(["冷落爽约", "言语伤人", "失信欺骗", "越界"]), na = {
  确认关系: "恋人",
  婚约: "订婚",
  结婚: "夫妻",
  无恋爱的性关系: "炮友",
  分手: "无",
  离婚: "无"
}, zw = /* @__PURE__ */ new Set([
  "青梅竹马",
  "主仆",
  "单恋",
  "冷战",
  "心结",
  "猜忌",
  "占有欲",
  "依赖",
  "口是心非",
  "敌意",
  "恐惧",
  "厌恶"
]), Mw = {
  陌生: 0,
  认识: 0,
  熟悉: 10,
  朋友: 15,
  暧昧: 30,
  倾心: 45,
  挚爱: 60
}, jw = 8, Rw = 12, Dw = 20, Nw = 2;
function Zw(e, t, n, s) {
  var r;
  const i = [];
  new Map(t.map((a) => [a.name, a]));
  const o = /* @__PURE__ */ new Map();
  for (const a of n) {
    const l = o.get(a.entity_name) ?? [];
    l.push(a), o.set(a.entity_name, l);
  }
  for (const a of t) {
    if (a.kind !== "npc" || a.status === "deceased" || !a.romance_enabled) continue;
    const l = o.get(a.name) ?? [], d = Cc(e, a.entity_id, "PLAYER"), u = Aw[a.romance_temperament ?? "常规"];
    let c = 0, h = 0, y = !1, v = 0, _ = 0, m = !1, p = [];
    const f = l.find((B) => B.axis === "init");
    if (f) {
      if (d.affection_value === void 0 && f.init_affection_stage) {
        const B = Xr.find((k) => k.name === f.init_affection_stage);
        B && (d.affection_value = B.min, y = !0, p.push(`开局(${B.name})`));
      }
      if (d.desire_value === void 0 && f.init_desire_stage) {
        const B = Qr.find((k) => k.name === f.init_desire_stage);
        B && (d.desire_value = B.min, m = !0);
      }
      !d.formal_title && f.init_title && (d.formal_title = f.init_title);
    }
    for (const B of l)
      if (B.axis === "affection" && B.strength) {
        const k = Object.hasOwn(qr, B.strength) ? qr[B.strength] : 0;
        k > 0 && (y = !0, Pw.has(B.type) ? h += k * u.sens : c += k * u.sens, B.evidence.trim() && p.push(B.evidence.trim().slice(0, 36)));
      } else if (B.axis === "desire" && B.strength)
        if (Object.hasOwn(ta, B.type)) {
          const k = ta[B.type][B.strength] ?? 0;
          k > 0 && (m = !0, _ += k * u.sticky);
        } else {
          const k = Object.hasOwn(ea, B.strength) ? ea[B.strength] : 0;
          k > 0 && (m = !0, v += k * u.sens);
        }
      else if (B.axis === "title") {
        if (!B.evidence.trim()) {
          i.push(`${a.name}名分事件缺依据已拒`);
          continue;
        }
        const k = Object.hasOwn(na, B.type) ? na[B.type] : void 0;
        k && (d.formal_title = k, p.push(`名分→${k}`));
      } else if (B.axis === "tags" && ((r = B.tags) != null && r.length)) {
        const k = [...new Set(B.tags.filter((z) => zw.has(z)))].slice(0, 5);
        k.length > 0 && (d.tags = k);
      }
    if (y) {
      const B = d.affection_value ?? 0, k = s.storyDay !== null ? String(s.storyDay) : s.storyTime.slice(0, 10), z = d.affection_daily_key === k ? d.affection_daily_gain ?? 0 : 0, L = Math.min(
        c,
        jw,
        Math.max(0, Rw - z)
      );
      d.affection_value = bn(B + L - h), d.affection_daily_key = k, d.affection_daily_gain = z + L;
    }
    d.affection_value !== void 0 && (d.affection_stage = Bs(
      d.affection_value,
      d.affection_stage,
      Xr,
      !1
    ), y && (Hi(
      d,
      "affection",
      d.affection_value,
      d.affection_stage,
      p.join("；") || "恋爱互动",
      s
    ), i.push(`${a.name}好感→${d.affection_stage}`)));
    let x = 0;
    s.storyDay !== null && d.last_interaction_day != null && s.storyDay > d.last_interaction_day && (x = s.storyDay - d.last_interaction_day);
    const F = x * Nw * u.sticky;
    if (m || d.desire_value !== void 0 && F > 0) {
      const B = d.desire_value ?? 0, k = bn(B + Math.min(v, Dw)), z = Mw[d.affection_stage ?? "陌生"] ?? 0, L = Math.min(_ + F, Math.max(0, k - z));
      d.desire_value = bn(k - L), d.desire_stage = Bs(
        d.desire_value,
        d.desire_stage,
        Qr,
        !1
      ), m && Hi(d, "desire", d.desire_value, d.desire_stage, "情欲变化", s);
    }
    s.storyDay !== null && (y || m) && (d.last_interaction_day = s.storyDay);
  }
  return i;
}
const sa = {
  无: 1,
  体外射精: 0.25,
  避孕套: 0.05,
  安全套: 0.05,
  短效避孕药: 0.03,
  紧急避孕药: 0.15,
  宫内节育器: 0.01,
  结扎: 0
};
function ia(e, t) {
  const n = Math.max(10, t - 14);
  return e <= 5 ? "月经期" : e < n - 1 ? "卵泡期" : e <= n + 1 ? "排卵期" : "黄体期";
}
function Fw(e, t) {
  const n = Math.max(10, t - 14), s = Math.abs(e - n);
  return s === 0 ? 0.3 : s === 1 ? 0.24 : s === 2 ? 0.15 : s <= 4 ? 0.06 : 0.01;
}
function Lw(e, t) {
  if (!e.physiology) {
    const n = 26 + Math.floor(t() * 7);
    e.physiology = {
      applicable: !0,
      cycle_length_days: n,
      cycle_day: 1 + Math.floor(t() * n),
      awareness: "未知",
      last_checked_day: null,
      warnings: []
    };
  }
  return e.physiology;
}
function Uw(e, t, n, s = Math.random) {
  const i = [], o = /* @__PURE__ */ new Map();
  for (const r of t) {
    const a = o.get(r.entity_name) ?? [];
    a.push(r), o.set(r.entity_name, a);
  }
  for (const r of e) {
    if (r.kind !== "npc" || r.status === "deceased") continue;
    const a = o.get(r.name) ?? [];
    if (!r.physiology && a.length === 0) continue;
    const l = Lw(r, s), d = [], u = a.find((y) => y.kind === "init");
    if (u && (u.applicable !== void 0 && (l.applicable = u.applicable), u.cycle_day !== void 0 && (l.cycle_day = u.cycle_day), u.protection && (l.protection = u.protection), u.awareness && (l.awareness = u.awareness)), !l.applicable) {
      l.warnings = [];
      continue;
    }
    const c = l.cycle_length_days ?? 28;
    if (l.cycle_length_days = c, n !== null) {
      const y = l.last_checked_day;
      if (y != null && n > y) {
        const v = n - y;
        if (l.conception_day != null)
          l.pregnancy_week = Math.min(42, Math.floor((n - l.conception_day) / 7)), l.phase = `孕${l.pregnancy_week}周`;
        else if (l.lactation_month !== void 0)
          l.lactation_month = Math.round((l.lactation_month + v / 30) * 10) / 10, l.phase = `哺乳期${l.lactation_month}月`;
        else {
          const _ = l.cycle_day ?? 1;
          l.cycle_day = (_ - 1 + v) % c + 1, l.phase = ia(l.cycle_day, c);
        }
      } else l.phase || (l.phase = l.conception_day != null ? `孕${Math.max(0, Math.floor((n - l.conception_day) / 7))}周` : ia(l.cycle_day ?? 1, c));
      l.last_checked_day = n;
    }
    let h = !1;
    for (const y of a)
      if (y.kind === "awareness" && y.awareness)
        l.awareness = y.awareness, i.push(`${r.name}怀孕知晓→${y.awareness}`);
      else if (y.kind === "birth")
        l.conception_day = null, l.pregnancy_week = void 0, l.lactation_month = 0, l.awareness = "已确认", l.phase = "哺乳期0月", i.push(`${r.name}分娩→哺乳期`);
      else if (y.kind === "intercourse") {
        if (l.conception_day != null || h) continue;
        const v = (y.protection ?? "").trim();
        if (!v || !Object.hasOwn(sa, v)) {
          d.push(`防护缺失或无法识别（"${v || "空"}"），已跳过受孕判定`);
          continue;
        }
        h = !0;
        const _ = Fw(l.cycle_day ?? 14, c), m = Math.min(1.3, 1 + Math.max(0, (y.count ?? 1) - 1) * 0.1), p = Math.min(0.95, _ * sa[v] * m);
        s() < p && n !== null && (l.conception_day = n, l.pregnancy_week = 0, l.awareness = "未知", l.phase = "孕0周", i.push(`${r.name}触发受孕（本人未知，p=${p.toFixed(3)}）`));
      }
    l.warnings = d;
  }
  return i;
}
function Bw(e, t = null) {
  const n = String(e ?? "").trim();
  if (!n) return t;
  const s = n.match(/(?:第\s*(\d+)\s*[天日]|day\s*(\d+))/i);
  if (s) return Number(s[1] ?? s[2]);
  const i = n.match(/(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})/);
  if (i) {
    const o = Number(i[1]), r = Number(i[2]), a = Number(i[3]);
    return Math.floor(Date.UTC(o, r - 1, a) / 864e5);
  }
  return t;
}
function Kw(e, t) {
  const n = e.trim().replace(/\b24:00\b/g, "23:59");
  return n ? { storyTime: n } : { storyTime: t, note: t ? "未提供新时间，沿用上轮" : void 0 };
}
function Vw(e, t, n, s = Math.random) {
  const i = Math.floor(s() * 100) + 1, o = n === "high" ? { smooth: 18, rough: 48, blocked: 78 } : n === "mid" ? { smooth: 35, rough: 68, blocked: 90 } : { smooth: 60, rough: 86, blocked: 96 };
  let r, a;
  return i <= o.smooth ? (r = "顺利", a = "时机恰当，未触发额外阻力。") : i <= o.rough ? (r = "磕绊但成", a = "达成主要意图，但需留下小代价、迟到或一处细微痕迹。") : i <= o.blocked ? (r = "受阻", a = "外部干扰/条件不足导致推进失败，需改道、延期或寻求外援。") : (r = "反噬暴露", a = "行动败露或激起反扑，应留下可观察线索并升级相关风险。"), { actor_id: e, action: t, risk_level: n, roll: i, outcome: r, friction_note: a };
}
function Jw(e, t, n, s, i, o) {
  if (t === null) return { threads: e, memories: [], missedIds: [] };
  const r = [], a = [];
  return { threads: e.map((d) => {
    var h;
    if (d.due_day === null || d.due_day >= t || d.status === "completed" || d.status === "missed" || d.status === "cancelled")
      return d;
    const u = ((h = d.missed_outcome) == null ? void 0 : h.trim()) || `因无人干预而错失时机（${d.title}）`;
    a.push(d.thread_id);
    const c = `[错过] ${d.title}：${u}`;
    return r.push({
      memory_id: Le("mem"),
      chat_id: i,
      kind: "episodic",
      owner_ids: d.owner_id ? [d.owner_id] : [],
      entity_ids: d.owner_id ? [d.owner_id, ...d.counterparty_ids] : [...d.counterparty_ids],
      concepts: ["错过", "过期结算"],
      summary: c,
      source_type: "system",
      source_detail: `线程 ${d.thread_id} 到期自动结算`,
      salience: d.kind === "world_plot" ? "high" : "normal",
      pinned: !1,
      locked: !1,
      reveal_order: o,
      created_rev_id: s,
      content_hash: Gt(c),
      story_time: n,
      story_day: t,
      created_at: Date.now()
    }), {
      ...d,
      status: "missed",
      result: u,
      resolved_mode: "auto_missed",
      last_progress_time: n
    };
  }), memories: r, missedIds: a };
}
function Ww(e, t) {
  return t === null ? e : e.map((n) => (n.status === "latent" || n.status === "ripe") && t - n.earliest_reveal_day > n.ttl_days ? { ...n, status: "dead" } : n.status === "latent" && t >= n.earliest_reveal_day ? { ...n, status: "ripe" } : n);
}
function yt(e, t) {
  if (t)
    return e.find((n) => n.entity_id === t) ?? e.find((n) => n.name === t) ?? e.find((n) => n.aliases.includes(t));
}
function Tc(e) {
  let t = 0;
  for (const n of e) {
    const s = n.thread_id.match(/^T(\d+)$/);
    s && (t = Math.max(t, Number(s[1])));
  }
  return `T${t + 1}`;
}
function Hw(e, t) {
  const n = (e == null ? void 0 : e.kind) ?? t.kind, s = n === "growth" ? 8 : 30;
  let i = (e == null ? void 0 : e.value) ?? 50;
  if (t.delta !== void 0) {
    const r = Math.max(-s, Math.min(s, t.delta));
    i = Math.max(0, Math.min(100, i + r));
  } else if (t.value !== void 0) {
    const r = t.value - i, a = Math.max(-s, Math.min(s, r));
    i = Math.max(0, Math.min(100, i + a));
  }
  const o = t.trend ?? (e ? i > e.value ? "rising" : i < e.value ? "falling" : "stable" : "stable");
  return {
    metric_id: (e == null ? void 0 : e.metric_id) ?? t.metric_id ?? Le("met"),
    name: t.name,
    kind: n,
    value: Math.round(i),
    trend: o,
    region_id: t.region_id ?? (e == null ? void 0 : e.region_id) ?? null,
    faction_id: t.faction_id ?? (e == null ? void 0 : e.faction_id) ?? null,
    visibility: t.visibility ?? (e == null ? void 0 : e.visibility) ?? "public",
    rationale: t.rationale || (e == null ? void 0 : e.rationale) || ""
  };
}
function Gw(e, t, n) {
  const s = wc(e), i = [], o = [];
  let r = null;
  if (t.player_location.trim()) {
    const u = t.player_location.split("·")[0].trim();
    let c = s.entities.find((h) => h.kind === "region" && h.name === u);
    c || (c = {
      entity_id: Le("reg"),
      kind: "region",
      name: u,
      aliases: [],
      identity_anchor: u,
      locked_fields: [],
      status: "active",
      last_mentioned_floor: n.floor,
      last_mentioned_day: n.storyDay,
      state: {
        location_region_id: null,
        location_detail: t.player_location,
        doing: "",
        mood_state: "",
        next_intent: "",
        core_changed_at_time: n.storyTime,
        core_stagnant_rounds: 0,
        changed_fields: ["新建"]
      }
    }, s.entities.push(c)), r = c.entity_id;
  }
  for (const u of t.new_entities)
    !u.name.trim() || yt(s.entities, u.name) || (s.entities.push({
      entity_id: Le(u.kind),
      kind: u.kind,
      name: u.name.trim(),
      aliases: u.aliases ?? [],
      identity_anchor: u.identity_anchor,
      speech_habit: u.speech_habit,
      locked_fields: [],
      status: "active",
      last_mentioned_floor: n.floor,
      last_mentioned_day: n.storyDay,
      state: {
        location_region_id: r,
        location_detail: u.location_detail ?? t.player_location,
        doing: "",
        mood_state: "",
        next_intent: "",
        core_changed_at_time: n.storyTime,
        core_stagnant_rounds: 0,
        changed_fields: ["新建"]
      }
    }), o.push(`建档:${u.name}`));
  const a = new Map(t.presence_map.map((u) => [u.name, u.mode]));
  for (const u of s.entities) {
    const c = a.get(u.name);
    c && (u.last_mentioned_floor = n.floor, u.last_mentioned_day = n.storyDay ?? u.last_mentioned_day, u.status === "sleeping_auto" && (u.status = "active", o.push(`唤醒:${u.name}`)), c === "on_scene" && u.state.proactive_reach && (u.state.proactive_reach = null));
  }
  for (const u of t.on_scene_updates) {
    const c = yt(s.entities, u.name);
    if (!c || c.status === "deceased") continue;
    const h = [], y = (v, _) => {
      _ === void 0 || c.locked_fields.includes(v) || c.state[v] !== _ && (c.state[v] = _, h.push(v));
    };
    y("doing", u.doing), y("mood_state", u.mood_state), y("next_intent", u.next_intent), y("location_detail", u.location_detail), y("attire_items", u.attire_items), y("injury_stamina", u.injury_stamina), y("afterglow_note", u.afterglow_note), h.length > 0 && (c.state.core_changed_at_time = n.storyTime, c.state.core_stagnant_rounds = 0, c.state.changed_fields = [.../* @__PURE__ */ new Set([...c.state.changed_fields, ...h])]);
  }
  for (const u of t.new_promises) {
    const c = yt(s.entities, u.owner_name);
    s.threads.push({
      thread_id: Tc(s.threads),
      kind: "promise",
      owner_id: (c == null ? void 0 : c.entity_id) ?? null,
      counterparty_ids: ["PLAYER"],
      location_region_id: r,
      title: u.title,
      content: u.content,
      frozen: !0,
      source_quote: u.source_quote,
      visibility: "public",
      status: "active",
      due_day: u.due_day ?? null,
      due_label: u.due_label,
      last_progress_time: n.storyTime,
      stagnant_rounds: 0
    });
  }
  for (const u of t.resolved_promise_ids) {
    const c = s.threads.find((h) => h.thread_id === u.thread_id);
    !c || c.status === "completed" || c.status === "cancelled" || (c.status = u.status, c.result = u.result, c.resolved_mode = "on_scene", c.last_progress_time = n.storyTime);
  }
  for (const u of t.deceased_reports) {
    const c = yt(s.entities, u.name);
    !c || c.status === "deceased" || (c.status = "deceased", c.deceased_at = u.deceased_at || n.storyTime, c.deceased_reason = u.reason, o.push(`已故:${c.name}`));
  }
  for (const u of t.memory_events) {
    if (!u.summary.trim()) continue;
    if ((u.source_type === "witnessed" || u.source_type === "told") && !u.source_detail.trim()) {
      o.push(`丢弃无来源记忆:${u.summary.slice(0, 16)}`);
      continue;
    }
    const c = u.owner_names.map((y) => {
      var v;
      return (v = yt(s.entities, y)) == null ? void 0 : v.entity_id;
    }).filter((y) => !!y), h = u.entity_names.map((y) => {
      var v;
      return (v = yt(s.entities, y)) == null ? void 0 : v.entity_id;
    }).filter((y) => !!y);
    i.push({
      memory_id: Le("mem"),
      chat_id: n.chatId,
      kind: u.source_type === "rumor" ? "rumor" : "episodic",
      owner_ids: c,
      entity_ids: [.../* @__PURE__ */ new Set([...c, ...h])],
      concepts: [],
      summary: u.summary.trim().slice(0, 200),
      source_type: u.source_type,
      source_detail: u.source_detail,
      salience: u.salience,
      pinned: !1,
      locked: !1,
      reveal_order: n.storyOrder,
      created_rev_id: n.revId,
      content_hash: Gt(u.summary.trim()),
      story_time: n.storyTime,
      story_day: n.storyDay,
      created_at: Date.now()
    });
  }
  for (const u of t.world_ripples) {
    const c = u.channels.map((h) => {
      var y;
      return ((y = yt(s.entities, h)) == null ? void 0 : y.entity_id) ?? h;
    }).filter(Boolean);
    s.rumors.push({
      rumor_id: Le("rum"),
      status: c.length === 0 ? "ripe" : "latent",
      core_fact: `${u.title}：${u.content}`,
      mutated_text: u.mutated_text || `${u.title}：${u.content}`,
      channels: c.length > 0 ? c : r ? [r] : [],
      earliest_reveal_day: (n.storyDay ?? 0) + (c.length > 0 ? 1 : 0),
      ttl_days: 7,
      visibility: u.visibility
    });
  }
  const l = {
    revId: n.revId,
    floor: n.floor,
    storyTime: n.storyTime,
    storyDay: n.storyDay
  };
  n.stanceEnabled && t.stance_events.length > 0 && o.push(...Iw(s.relations, s.entities, t.stance_events, l)), s.entities.some((u) => u.romance_enabled) && o.push(...Zw(s.relations, s.entities, t.romance_events, l)), n.physiologyEnabled && o.push(
    ...Uw(s.entities, t.physiology_events, n.storyDay, n.rng)
  );
  const d = Jw(
    s.threads,
    n.storyDay,
    n.storyTime,
    n.revId,
    n.chatId,
    n.storyOrder
  );
  return s.threads = d.threads, i.push(...d.memories), s.rumors = Ww(s.rumors, n.storyDay), {
    snapshot: s,
    memories: i,
    playerRegionId: r,
    notes: o,
    missedThreadIds: d.missedIds
  };
}
function Yw(e, t, n) {
  const s = wc(e), i = [], o = [], r = [];
  for (const a of t.entity_updates) {
    const l = yt(s.entities, a.entity_id ?? a.name);
    if (!l) continue;
    if (l.status === "deceased") {
      o.push(`防诈尸拦截:${l.name}`);
      continue;
    }
    if (n.allowedOffscreenIds && l.kind === "npc" && !n.allowedOffscreenIds.has(l.entity_id)) {
      o.push(`越界名单拦截:${l.name}`);
      continue;
    }
    const d = [], u = (c, h) => {
      h === void 0 || l.locked_fields.includes(c) || JSON.stringify(l.state[c]) !== JSON.stringify(h) && (l.state[c] = h, d.push(c));
    };
    if (u("doing", a.doing), u("mood_state", a.mood_state), u("next_intent", a.next_intent), u("location_detail", a.location_detail), u("location_region_id", a.location_region_id), u("afterglow_note", a.afterglow_note), a.proactive_reach === null)
      u("proactive_reach", null);
    else if (a.proactive_reach) {
      const c = l.state.proactive_reach, h = c ? c.unanswered_rounds + 1 : 0;
      u("proactive_reach", {
        medium: a.proactive_reach.medium,
        message: a.proactive_reach.message,
        stage: h >= 2 ? "escalated" : "delivered",
        unanswered_rounds: h
      });
    }
    a.doctrine !== void 0 && l.kind === "faction" && !l.locked_fields.includes("doctrine") && (l.doctrine = a.doctrine, d.push("doctrine")), a.leverage !== void 0 && l.kind === "faction" && !l.locked_fields.includes("leverage") && (l.leverage = a.leverage, d.push("leverage")), d.length > 0 ? (l.state.core_changed_at_time = n.storyTime, l.state.core_stagnant_rounds = 0, l.state.changed_fields = [.../* @__PURE__ */ new Set([...l.state.changed_fields, ...d])]) : l.state.core_stagnant_rounds += 1;
  }
  for (const a of t.voice_snippets) {
    const l = yt(s.entities, a.entity_name);
    !l || l.status === "deceased" || (l.state.last_voice_snippet = a.text.trim().slice(0, 120));
  }
  for (const a of t.thread_ops)
    if (a.op === "add" && a.title && a.content) {
      const l = a.kind ?? "personal_plot";
      s.threads.push({
        thread_id: Tc(s.threads),
        kind: l,
        owner_id: a.owner_id ?? null,
        counterparty_ids: [],
        location_region_id: null,
        title: a.title,
        content: a.content,
        frozen: l === "promise",
        visibility: a.visibility ?? (l === "personal_plot" ? "secret" : "public"),
        status: "active",
        catalyst: a.catalyst,
        due_day: a.due_day ?? null,
        due_label: a.due_label,
        missed_outcome: a.missed_outcome,
        risk_level: a.risk_level,
        last_progress_time: n.storyTime,
        stagnant_rounds: 0
      });
    } else if (a.thread_id) {
      const l = s.threads.find((d) => d.thread_id === a.thread_id);
      if (!l) continue;
      a.op === "update" ? (a.content !== void 0 && !l.frozen ? l.content = a.content : a.content !== void 0 && l.frozen && a.content !== l.content && o.push(`冻结拦截:${l.thread_id}`), a.catalyst !== void 0 && (l.catalyst = a.catalyst), a.due_day !== void 0 && (l.due_day = a.due_day), a.due_label !== void 0 && (l.due_label = a.due_label), a.missed_outcome !== void 0 && (l.missed_outcome = a.missed_outcome), l.last_progress_time = n.storyTime, l.stagnant_rounds = 0) : a.op === "complete" ? (l.status = "completed", l.result = a.result ?? l.result, l.resolved_mode = "offscreen", l.last_progress_time = n.storyTime) : a.op === "cancel" && (l.status = "cancelled", l.result = a.result ?? l.result, l.resolved_mode = "offscreen", l.last_progress_time = n.storyTime);
    }
  for (const a of t.metric_ops) {
    const l = s.metrics.findIndex(
      (u) => a.metric_id && u.metric_id === a.metric_id || u.name === a.name
    ), d = Hw(l >= 0 ? s.metrics[l] : void 0, a);
    l >= 0 ? s.metrics[l] = d : s.metrics.push(d);
  }
  for (const a of t.rumor_ops)
    if (a.op === "add" && a.core_fact)
      s.rumors.push({
        rumor_id: Le("rum"),
        status: "latent",
        core_fact: a.core_fact,
        mutated_text: a.mutated_text ?? a.core_fact,
        channels: a.channels ?? [],
        earliest_reveal_day: a.earliest_reveal_day ?? (n.storyDay ?? 0) + 1,
        ttl_days: a.ttl_days ?? 7,
        visibility: a.visibility ?? "public"
      });
    else if (a.rumor_id) {
      const l = s.rumors.find((d) => d.rumor_id === a.rumor_id);
      if (!l) continue;
      a.op === "mutate" && a.mutated_text && (l.mutated_text = a.mutated_text), a.op === "adopt" && (l.status = "adopted");
    }
  for (const a of t.disclosure_ops) {
    const l = s.disclosure_edges.find(
      (u) => u.subject_id === a.subject_id && u.object_id === a.object_id && u.relation === a.relation
    );
    if (l) {
      !l.locked && a.reveal_order !== void 0 && (l.reveal_order = a.reveal_order);
      continue;
    }
    const d = {
      edge_id: Le("disc"),
      subject_id: a.subject_id,
      relation: a.relation,
      object_id: a.object_id,
      reveal_order: a.reveal_order ?? n.storyOrder,
      locked: !1
    };
    s.disclosure_edges.push(d), d.reveal_order <= n.storyOrder && r.push(d);
  }
  n.storyDay !== null && (s.place_traces = s.place_traces.filter(
    (a) => a.expires_day === null || a.expires_day >= n.storyDay
  ));
  for (const a of t.place_traces)
    !a.place_key.trim() || !a.description.trim() || s.place_traces.push({
      trace_id: Le("trc"),
      place_key: a.place_key.trim(),
      source_entity_id: a.source_entity_id ?? null,
      description: a.description.trim(),
      expires_day: a.expires_day ?? null
    });
  for (const a of t.memory_appends)
    if (a.summary.trim()) {
      if ((a.source_type === "witnessed" || a.source_type === "told") && !a.source_detail.trim()) {
        o.push(`丢弃无来源幕后记忆:${a.summary.slice(0, 16)}`);
        continue;
      }
      i.push({
        memory_id: Le("mem"),
        chat_id: n.chatId,
        kind: a.source_type === "rumor" ? "rumor" : "episodic",
        owner_ids: a.owner_ids,
        entity_ids: [.../* @__PURE__ */ new Set([...a.owner_ids, ...a.entity_ids])],
        concepts: a.concepts,
        summary: a.summary.trim().slice(0, 200),
        full_text: a.full_text,
        source_type: a.source_type,
        source_detail: a.source_detail,
        is_fallible: a.is_fallible,
        salience: a.salience,
        pinned: !1,
        locked: !1,
        reveal_order: n.storyOrder,
        created_rev_id: n.revId,
        content_hash: Gt(`${a.summary}${a.full_text ?? ""}`),
        story_time: n.storyTime,
        story_day: n.storyDay,
        created_at: Date.now()
      });
    }
  for (const a of t.reflections) {
    const l = yt(s.entities, a.entity_id);
    !l || !a.insight.trim() || i.push({
      memory_id: Le("ref"),
      chat_id: n.chatId,
      kind: "reflection",
      owner_ids: [l.entity_id],
      entity_ids: [l.entity_id],
      concepts: ["信念结晶", "反思"],
      summary: a.insight.trim().slice(0, 200),
      source_type: "inferred",
      source_detail: a.trigger || "幕后反思沉淀",
      salience: "high",
      pinned: !1,
      locked: !1,
      reveal_order: n.storyOrder,
      created_rev_id: n.revId,
      content_hash: Gt(a.insight.trim()),
      story_time: n.storyTime,
      story_day: n.storyDay,
      created_at: Date.now()
    });
  }
  return t.focal_highlights.length > 0 && (s.last_round_highlights = t.focal_highlights.slice(0, 3)), t.faction_turn_ran && n.storyDay !== null && (s.last_faction_turn_day = n.storyDay), { snapshot: s, memories: i, notes: o, revealedEdges: r };
}
const bs = /* @__PURE__ */ new Set([
  "的",
  "了",
  "和",
  "是",
  "在",
  "我",
  "你",
  "他",
  "她",
  "它",
  "们",
  "这",
  "那",
  "有",
  "就",
  "也",
  "都",
  "把",
  "被",
  "给",
  "到",
  "说",
  "着",
  "过",
  "个",
  "不",
  "没",
  "很",
  "与",
  "或",
  "及",
  "为",
  "之",
  "上",
  "下",
  "中",
  "里",
  "后",
  "前",
  "去",
  "来"
]);
function oa(e) {
  const t = String(e ?? "").toLowerCase(), n = [], s = t.match(/[a-z0-9_]+/g);
  s && n.push(...s.filter((o) => o.length >= 2));
  const i = t.match(/[\u4e00-\u9fff]+/g);
  if (i)
    for (const o of i) {
      if (o.length === 1) {
        bs.has(o) || n.push(o);
        continue;
      }
      o.length <= 4 && !bs.has(o) && n.push(o);
      for (let r = 0; r < o.length - 1; r++) {
        const a = o.slice(r, r + 2);
        (!bs.has(a[0]) || !bs.has(a[1])) && n.push(a);
      }
    }
  return n;
}
function Xw(e, t, n) {
  const s = t.filter((r) => r.reveal_order <= n), i = new Set(e.filter(Boolean));
  let o = !0;
  for (; o; ) {
    o = !1;
    for (const r of s)
      i.has(r.subject_id) && !i.has(r.object_id) ? (i.add(r.object_id), o = !0) : i.has(r.object_id) && !i.has(r.subject_id) && (i.add(r.subject_id), o = !0);
  }
  return i;
}
function Qw(e, t) {
  if (e.size === 0 || t.size === 0) return 0;
  let n = 0;
  for (const s of e) t.has(s) && n++;
  return n / (e.size + t.size - n);
}
const qw = {
  milestone: 2,
  high: 1.2,
  normal: 0.4,
  low: 0
};
function Ic(e, t, n) {
  var B;
  const s = Math.max(1, Math.min(n.limit ?? 8, 30)), i = n.sort_by ?? "hybrid", o = e.filter((k) => {
    var z;
    return !(!k.pinned && !n.ancestor_rev_ids.has(k.created_rev_id) || k.reveal_order > n.max_order || (z = n.kinds) != null && z.length && !n.kinds.includes(k.kind));
  });
  if (o.length === 0)
    return {
      hits: [],
      mode: "fallback_local",
      degrade_reasons: [],
      radar: "可见记忆库为空（0 条命中）"
    };
  const r = (B = n.entity_ids) != null && B.length ? Xw(n.entity_ids, t, n.max_order) : /* @__PURE__ */ new Set(), a = o.map(
    (k) => oa(`${k.summary} ${k.full_text ?? ""} ${k.concepts.join(" ")} ${k.source_detail}`)
  ), l = a.map((k) => new Set(k)), d = a.reduce((k, z) => k + z.length, 0) / Math.max(1, o.length), u = /* @__PURE__ */ new Map();
  for (const k of l)
    for (const z of k) u.set(z, (u.get(z) ?? 0) + 1);
  const c = [...new Set(oa(n.query))], h = o.length, y = 1.2, v = 0.75, _ = [];
  for (let k = 0; k < o.length; k++) {
    const z = o[k], L = a[k], W = /* @__PURE__ */ new Map();
    for (const se of L) W.set(se, (W.get(se) ?? 0) + 1);
    let ne = 0, ue = 0;
    for (const se of c) {
      const Z = W.get(se) ?? 0;
      if (!Z) continue;
      const A = u.get(se) ?? 0, $e = Math.log(1 + (h - A + 0.5) / (A + 0.5));
      ne += $e * (Z * (y + 1)) / (Z + y * (1 - v + v * L.length / Math.max(1, d))), A <= 2 && (ue += 1.5);
    }
    const ie = [];
    ne > 0 && ie.push(`BM25:${ne.toFixed(2)}`);
    let we = 0;
    if (r.size > 0) {
      const se = [.../* @__PURE__ */ new Set([...z.owner_ids, ...z.entity_ids])].filter(
        (Z) => r.has(Z)
      ).length;
      se > 0 && (we = 2.2 * se, ie.push(`实体命中:${se}`));
    }
    const st = qw[z.salience] + (z.pinned ? 1.5 : 0);
    z.pinned && ie.push("铭刻");
    const oe = i === "rarity" ? ue * 2.5 + ne * 0.8 + we : ne + we + st + ue * 0.25;
    c.length === 0 && r.size === 0 ? _.push({ memory: z, score: st + z.reveal_order * 0.01, reasons: ["近况先验"] }) : (ne > 0 || we > 0 || z.pinned && i !== "rarity") && _.push({ memory: z, score: oe, reasons: ie });
  }
  _.sort((k, z) => z.score - k.score || z.memory.reveal_order - k.memory.reveal_order);
  let m = [];
  if (i === "diversity" && _.length > s) {
    const k = Math.min(..._.map((ie) => ie.memory.reveal_order)), z = Math.max(..._.map((ie) => ie.memory.reveal_order)), L = Math.min(5, Math.max(1, z - k + 1)), W = Math.max(1, (z - k + 1) / L), ne = Array.from({ length: L }, () => []);
    for (const ie of _) {
      const we = Math.min(L - 1, Math.floor((ie.memory.reveal_order - k) / W));
      ne[we].push(ie);
    }
    let ue = 0;
    for (; m.length < s && ue < 10; ) {
      let ie = !1;
      for (const we of ne)
        we[ue] && m.length < s && (m.push(we[ue]), ie = !0);
      if (!ie) break;
      ue++;
    }
  } else {
    const k = new Map(o.map((L, W) => [L.memory_id, W])), z = [];
    for (const L of _) {
      if (m.length >= s) break;
      const W = l[k.get(L.memory.memory_id)];
      z.some((ue) => Qw(ue, W) > 0.72) && m.length >= Math.floor(s / 2) || (m.push(L), z.push(W));
    }
  }
  const p = /* @__PURE__ */ new Map();
  for (const k of _) {
    const z = k.memory.story_time ? k.memory.story_time.slice(0, 10) : `序${k.memory.reveal_order}`;
    p.set(z, (p.get(z) ?? 0) + 1);
  }
  const f = [...p.entries()].slice(0, 6).map(([k, z]) => `${k}(${z})`).join(" | "), x = _.length > m.length ? ` [尚有 ${_.length - m.length} 条未展示，可换关键词或 sort_by=rarity/diversity 补查]` : "", F = `盲区雷达：命中 ${_.length}/${o.length} 条｜分布：${f || "无"}${x}`;
  return {
    hits: m,
    mode: "fallback_local",
    degrade_reasons: [],
    radar: F
  };
}
function e0(e) {
  const t = e instanceof Float32Array ? e : new Float32Array(e), n = new Uint8Array(t.buffer, t.byteOffset, t.byteLength);
  let s = "";
  for (let i = 0; i < n.length; i++) s += String.fromCharCode(n[i]);
  return typeof btoa == "function" ? btoa(s) : Buffer.from(n).toString("base64");
}
function t0(e) {
  let t;
  if (typeof atob == "function") {
    const n = atob(e);
    t = new Uint8Array(n.length);
    for (let s = 0; s < n.length; s++) t[s] = n.charCodeAt(s);
  } else {
    const n = Buffer.from(e, "base64");
    t = new Uint8Array(n.buffer, n.byteOffset, n.byteLength);
  }
  return new Float32Array(t.buffer, t.byteOffset, Math.floor(t.byteLength / 4));
}
function n0(e, t) {
  const n = Math.min(e.length, t.length);
  if (n === 0) return 0;
  let s = 0, i = 0, o = 0;
  for (let a = 0; a < n; a++)
    s += e[a] * t[a], i += e[a] * e[a], o += t[a] * t[a];
  const r = Math.sqrt(i) * Math.sqrt(o);
  return r === 0 ? 0 : s / r;
}
function s0(e) {
  const t = e.trim().replace(/\/+$/, "");
  return t ? /\/embeddings$/i.test(t) ? t : /\/v\d+$/i.test(t) ? `${t}/embeddings` : `${t}/v1/embeddings` : "";
}
async function ra(e, t, n, s) {
  const i = s0(e.baseUrl), o = new AbortController(), r = setTimeout(() => o.abort(new Error("Embedding 超时")), e.timeoutMs ?? 2e4), a = () => o.abort(s == null ? void 0 : s.reason);
  s && s.addEventListener("abort", a, { once: !0 });
  try {
    const l = await n(i, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...e.apiKey.trim() ? { Authorization: `Bearer ${e.apiKey.trim()}` } : {}
      },
      body: JSON.stringify({ model: e.model.trim(), input: t }),
      signal: o.signal
    });
    if (!l.ok) throw new Error(`Embedding HTTP ${l.status}`);
    const u = ((await l.json()).data ?? []).slice().sort((c, h) => (c.index ?? 0) - (h.index ?? 0));
    if (u.length !== t.length) throw new Error("Embedding 返回条数不匹配");
    return u.map((c) => c.embedding);
  } finally {
    clearTimeout(r), s == null || s.removeEventListener("abort", a);
  }
}
function i0(e, t, n = 60) {
  const s = /* @__PURE__ */ new Map(), i = (o, r) => {
    o.forEach((a, l) => {
      const d = a.memory.memory_id, u = 1 / (n + l + 1), c = s.get(d);
      c ? (c.score += u, c.hit.reasons = [...c.hit.reasons, r]) : s.set(d, { hit: { memory: a.memory, score: u, reasons: [...a.reasons, r] }, score: u });
    });
  };
  return i(e, "L1"), i(t, "L2"), [...s.values()].map((o) => ({ ...o.hit, score: o.score })).sort((o, r) => r.score - o.score);
}
function Ac(e) {
  const t = /* @__PURE__ */ new Set(), n = [];
  for (const s of String(e ?? "").split(/\r?\n/)) {
    const i = s.replace(/#.*$/, "").trim();
    if (i)
      for (const o of i.split(/[,;，；]/)) {
        const r = o.trim();
        r && !t.has(r) && (t.add(r), n.push(r));
      }
  }
  return n;
}
class o0 {
  constructor() {
    it(this, "cursor", 0);
    it(this, "cooldowns", /* @__PURE__ */ new Map());
  }
  acquire(t, n = Date.now()) {
    if (t.length === 0) return null;
    for (let s = 0; s < t.length; s++) {
      const i = (this.cursor + s) % t.length, o = t[i], r = this.cooldowns.get(o) ?? 0;
      if (n >= r)
        return this.cursor = (i + 1) % t.length, o;
    }
    return null;
  }
  cool(t, n, s = Date.now()) {
    this.cooldowns.set(t, s + n);
  }
}
const r0 = new o0();
async function a0(e, t, n, s, i, o) {
  const r = Ac(e.keysRaw);
  if (!r.length || !e.baseUrl.trim() || !e.model.trim())
    throw new Error("Decisions Key 池或地址为空");
  const a = e.baseUrl.trim().replace(/\/+$/, ""), l = /\/decisions$/i.test(a) ? a : `${a}/v1beta/decisions`, d = /* @__PURE__ */ new Map();
  for (let u = 0; u < n.length; u += 15) {
    const c = n.slice(u, u + 15), h = {};
    c.forEach((_, m) => {
      h[`q${m}`] = {
        type: "score",
        max_score: 3,
        prompt: `记忆「${_.memory.summary}」对当前查询有多相关？0=无关 1=略关 2=相关 3=关键`
      };
    });
    let y = !1, v = "";
    for (let _ = 0; _ < Math.max(1, r.length); _++) {
      const m = i.acquire(r);
      if (!m) {
        v = "全部 Decisions Key 冷却中";
        break;
      }
      const p = new AbortController(), f = setTimeout(() => p.abort(new Error("Decisions 超时")), e.timeoutMs ?? 12e3), x = () => p.abort(o == null ? void 0 : o.reason);
      o && o.addEventListener("abort", x, { once: !0 });
      try {
        const F = await s(`${l}?key=${encodeURIComponent(m)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: e.model.trim(),
            input: `查询意图：${t}`,
            questions: h
          }),
          signal: p.signal
        });
        if (F.status === 429) {
          i.cool(m, 6e4), v = "HTTP 429 限流";
          continue;
        }
        if (F.status === 401 || F.status === 403) {
          i.cool(m, 3e5), v = `HTTP ${F.status} 鉴权失败`;
          continue;
        }
        if (!F.ok) {
          v = `Decisions HTTP ${F.status}`;
          break;
        }
        const k = (await F.json()).answers ?? {};
        c.forEach((z, L) => {
          const W = k[`q${L}`];
          W && typeof W.score == "number" && Number.isFinite(W.score) && d.set(z.memory.memory_id, {
            score: W.score,
            confidence: typeof W.confidence == "number" ? W.confidence : 0
          });
        }), y = !0;
        break;
      } finally {
        clearTimeout(f), o == null || o.removeEventListener("abort", x);
      }
    }
    if (!y) throw new Error(v || "Decisions 精排失败");
  }
  return n.map((u) => {
    const c = d.get(u.memory.memory_id);
    return c ? {
      ...u,
      score: c.score * 10 + c.confidence + u.score,
      reasons: [...u.reasons, `L3:${c.score}`]
    } : u;
  }).sort((u, c) => c.score - u.score);
}
async function aa(e) {
  var v, _, m, p;
  const t = e.fetchFn ?? fetch, n = e.keyPool ?? r0, s = Math.max(1, Math.min(e.request.limit ?? 8, 30)), i = [], o = Ic(e.allMemories, e.disclosureEdges, {
    ...e.request,
    limit: Math.max(s * 2, 16)
  }), r = e.allMemories.filter(
    (f) => {
      var x;
      return (f.pinned || e.request.ancestor_rev_ids.has(f.created_rev_id)) && f.reveal_order <= e.request.max_order && (!((x = e.request.kinds) != null && x.length) || e.request.kinds.includes(f.kind));
    }
  ), a = (v = e.config) == null ? void 0 : v.embedding;
  let l = !1, d = [];
  if ((_ = a == null ? void 0 : a.baseUrl) != null && _.trim() && a.model.trim() && e.request.query.trim() && r.length > 0)
    try {
      const f = await e.repo.getVectorsByModel(e.chatId, a.model.trim()), x = new Map(f.map((z) => [z.memory_id, z])), F = r.filter(
        (z) => {
          var L;
          return ((L = x.get(z.memory_id)) == null ? void 0 : L.content_hash) !== z.content_hash;
        }
      );
      if (F.length > 0) {
        const z = F.map((ne) => `${ne.summary} ${ne.full_text ?? ""}`.trim()), L = await ra(a, z, t, e.signal), W = F.map((ne, ue) => ({
          memory_id: ne.memory_id,
          model: a.model.trim(),
          chat_id: e.chatId,
          dimension: L[ue].length,
          content_hash: ne.content_hash,
          vec_f32b64: e0(L[ue]),
          updated_at: Date.now()
        }));
        await e.repo.upsertVectors(W);
        for (const ne of W) x.set(ne.memory_id, ne);
      }
      const [B] = await ra(a, [e.request.query], t, e.signal), k = new Float32Array(B);
      d = r.map((z) => {
        const L = x.get(z.memory_id);
        if (!L) return null;
        const W = n0(k, t0(L.vec_f32b64));
        return { memory: z, score: W, reasons: [`vec:${W.toFixed(2)}`] };
      }).filter((z) => !!z).sort((z, L) => L.score - z.score).slice(0, Math.max(s * 2, 16)), l = !0;
    } catch (f) {
      i.push(`L2降级: ${f instanceof Error ? f.message : String(f)}`);
    }
  let u = l ? i0(o.hits, d) : o.hits;
  const c = (m = e.config) == null ? void 0 : m.decisions;
  let h = !1;
  if ((p = c == null ? void 0 : c.baseUrl) != null && p.trim() && c.model.trim() && Ac(c.keysRaw).length > 0 && e.request.query.trim() && u.length > 0)
    try {
      u = await a0(
        c,
        e.request.query,
        u.slice(0, 15),
        t,
        n,
        e.signal
      ), h = !0;
    } catch (f) {
      i.push(`L3降级: ${f instanceof Error ? f.message : String(f)}`);
    }
  const y = l && h ? "full" : l && !h ? "degraded_no_l3" : !l && h ? "degraded_no_l2" : "fallback_local";
  return {
    hits: u.slice(0, s),
    mode: y,
    degrade_reasons: i,
    radar: `${o.radar}｜通道=${y}`
  };
}
class l0 {
  constructor() {
    it(this, "listeners", /* @__PURE__ */ new Map());
  }
  on(t, n) {
    const s = this.listeners.get(t) ?? /* @__PURE__ */ new Set();
    return s.add(n), this.listeners.set(t, s), () => s.delete(n);
  }
  emit(t, n) {
    const s = this.listeners.get(t);
    if (s)
      for (const i of s) i(n);
  }
}
function c0(e) {
  async function t(n) {
    const s = await e.getChat(n);
    return s != null && s.head_rev_id ? e.getRevision(s.head_rev_id) : null;
  }
  return {
    getCurrentRevision: t,
    async getActiveEntities(n, s) {
      const i = await t(n);
      return i ? i.snapshot.entities.filter(
        (o) => o.status === "active" && (s === void 0 || o.kind === s)
      ) : [];
    },
    async getActiveThreads(n) {
      const s = await t(n);
      return s ? s.snapshot.threads.filter(
        (i) => i.status === "active" || i.status === "incubating" || i.status === "converging"
      ) : [];
    },
    async getReachableRumors(n, s) {
      const i = await t(n);
      if (!i) return [];
      const o = s ?? i.player_region_id;
      return i.snapshot.rumors.filter(
        (r) => r.visibility === "public" && r.status === "ripe" && (r.channels.length === 0 || o !== null && r.channels.includes(o))
      );
    },
    async getRelations(n, s) {
      const i = await t(n);
      return i ? i.snapshot.relations.filter(
        (o) => !s || o.from_id === s || o.to_id === s
      ) : [];
    },
    async searchMemories(n, s) {
      const i = await t(n);
      if (!i)
        return {
          hits: [],
          mode: "fallback_local",
          degrade_reasons: [],
          radar: "尚无修订版"
        };
      const o = await e.listRevisions(n), r = vn(o, i.rev_id), a = await e.listMemories(n, {
        revIds: r,
        maxRevealOrder: i.story_order
      });
      return Ic(a, i.snapshot.disclosure_edges, {
        query: s.query,
        entity_ids: s.entity_ids,
        kinds: s.kinds,
        limit: s.limit,
        max_order: i.story_order,
        ancestor_rev_ids: r
      });
    },
    async getRecentScenes(n, s = 10) {
      return e.listScenes(n, void 0, s);
    }
  };
}
const u0 = 3, Pc = [
  {
    id: "stance",
    isEnabled: (e) => e.switches.stance,
    stage1Prompt: () => [
      "【立场事件（仅非恋爱在场 NPC）】",
      '只报事实：stance_events 每项含 entity_name、kind("init"|"shift")、direction("拉近"|"疏远")、strength("微"|"小"|"中"|"大")、evidence(正文原文依据)。严禁输出数字。'
    ].join(`
`)
  },
  {
    id: "romance",
    isEnabled: (e, t) => t.entities.some((n) => n.kind === "npc" && n.status !== "deceased" && n.romance_enabled),
    stage1Prompt: () => [
      "【恋爱事件（仅已标记恋爱对象的 NPC）】",
      '只报事实：romance_events 每项含 entity_name、axis("init"|"affection"|"desire"|"title"|"tags")、type、strength("微"|"小"|"中"|"大")、evidence(名分变更必填原文依据)。严禁输出数字。'
    ].join(`
`)
  },
  {
    id: "physiology",
    isEnabled: (e) => e.switches.physiology,
    stage1Prompt: () => [
      "【女性生理事件（仅可怀孕角色，开关已启用）】",
      '只报事实：physiology_events 每项含 entity_name、kind("init"|"intercourse"|"awareness"|"birth")、protection(必须写明具体措施如"避孕套"/"无"/"短效避孕药")、count、awareness("未知"|"疑似"|"已确认")、evidence。严禁自行判断是否怀孕。'
    ].join(`
`)
  },
  {
    id: "faction-turn",
    isEnabled: (e, t, n) => !e.switches.faction_turn || !t.entities.some((i) => i.kind === "faction" && i.status === "active") ? !1 : t.last_faction_turn_day === null || n !== null && n - t.last_faction_turn_day >= u0 ? !0 : t.metrics.some((i) => i.kind === "pressure" && i.value >= 75),
    stage2Prompt: (e) => [
      "【本轮触发：势力博弈回合】",
      "请根据各方底线与筹码推演组织级博弈（结盟/施压/断供/吞并/暗中反制），提交时标记 faction_turn_ran=true：",
      ...e.entities.filter((n) => n.kind === "faction" && n.status === "active").map(
        (n) => `- ${n.name}（id=${n.entity_id}）｜底线：${n.doctrine || "未设定"}｜筹码：${n.leverage || "未设定"}`
      )
    ].join(`
`)
  }
];
function d0(e, t, n) {
  return Pc.filter((s) => s.stage1Prompt && s.isEnabled(e, t, n)).map((s) => s.stage1Prompt()).join(`

`);
}
function f0(e, t, n) {
  return Pc.filter((s) => s.stage2Prompt && s.isEnabled(e, t, n)).map((s) => s.stage2Prompt(t)).join(`

`);
}
const h0 = {
  calm: "自主度：静水。保持温和守序的日常推进，不制造剧烈个人转折。",
  living: "自主度：活水。允许个人尺度的不可逆小决定（换差事、失约放弃、NPC 间闹翻或结盟）。",
  wild: "自主度：野生。允许高风险暗线与危机在无人干预时走向局部转折或提前摊牌。"
};
function p0(e) {
  const t = e.baseSnapshot.entities.filter((r) => r.status !== "archived").map((r) => `${r.name}(${r.kind}${r.status === "deceased" ? ",已故" : ""})`).join("、"), n = e.baseSnapshot.threads.filter((r) => r.kind === "promise" && r.status === "active").map((r) => `${r.thread_id}: ${r.title} — ${r.content}`).join(`
`), i = [
    "你是「彼方世界」的 Stage 1 现场书记员。",
    "职责：只从本轮正文与玩家输入中精准提取客观现场事实，严禁编造未发生的情节，严禁预测幕后角色活动。",
    "铁律：",
    "1. 只输出一个合法 JSON 对象，字段名严格遵循下方契约；",
    "2. 已故角色绝不复活；锁定字段不要改写；",
    "3. 新承诺（new_promises）写入后即冻结，必须保留具体物品名/地点/时间，严禁泛化；",
    "4. memory_events 中 source_type 为 witnessed/told 时必须写明 source_detail；",
    "5. 立场与恋爱只报方向/类型/强度/依据，严禁输出数字。",
    d0(
      e.chat,
      e.baseSnapshot,
      e.previousStoryDay
    )
  ].filter(Boolean).join(`

`), o = [
    `【上一轮权威时间】${e.previousStoryTime || "未知"}`,
    `【已知实体】${t || "无"}`,
    n ? `【进行中承诺】
${n}` : "",
    e.worldLore ? `【相关常驻设定】
${e.worldLore}` : "",
    e.userInput ? `【本轮玩家输入】
${e.userInput}` : "",
    `【本轮最新正文】
${e.latestReply}`,
    [
      "【输出 JSON 契约】",
      "{",
      '  "story_time": "字符串（若正文未推进时间则沿用上一轮）",',
      '  "time_span_hours": 0,',
      '  "player_location": "地区·细处",',
      '  "presence_map": [{"name":"","mode":"on_scene|mentioned|remote"}],',
      '  "new_entities": [{"name":"","kind":"npc|faction|region","identity_anchor":"","speech_habit":"","location_detail":""}],',
      '  "on_scene_updates": [{"name":"","doing":"","mood_state":"","next_intent":"","location_detail":"","afterglow_note":""}],',
      '  "new_promises": [{"owner_name":"","title":"","content":"","source_quote":"","due_day":null,"due_label":""}],',
      '  "resolved_promise_ids": [{"thread_id":"T1","status":"completed|cancelled","result":""}],',
      '  "stance_events": [],',
      '  "romance_events": [],',
      '  "memory_events": [{"owner_names":[],"entity_names":[],"summary":"","source_type":"witnessed|told|inferred|rumor","source_detail":"","salience":"normal"}],',
      '  "world_ripples": [{"title":"","content":"","visibility":"public|secret","channels":[],"mutated_text":""}],',
      '  "deceased_reports": [{"name":"","deceased_at":"","reason":""}]',
      "}"
    ].join(`
`)
  ].filter(Boolean).join(`

`);
  return [
    { role: "system", content: i },
    { role: "user", content: o }
  ];
}
function m0(e) {
  const t = new Set(e.offscreenNpcIds), n = e.snapshot.entities.filter(
    (c) => c.kind === "npc" && c.status === "active" && t.has(c.entity_id)
  ), s = e.snapshot.metrics.map((c) => `- ${c.name}[${c.kind}] ${c.value}/100 (${c.trend}) ${c.rationale}`).join(`
`), i = e.snapshot.threads.filter((c) => c.status === "active" || c.status === "incubating" || c.status === "converging").map(
    (c) => `- ${c.thread_id}[${c.kind}/${c.visibility}] ${c.title}：${c.content}` + (c.due_day !== null ? `（截止日:${c.due_day}）` : "") + (c.catalyst ? ` 引信:${c.catalyst}` : "")
  ).join(`
`), o = n.map(
    (c) => `- ${c.name}(id=${c.entity_id})｜${c.identity_anchor}` + (c.speech_habit ? `｜腔调:${c.speech_habit}` : "") + `｜位置:${c.state.location_detail || "未知"}｜在做:${c.state.doing || "未知"}｜意图:${c.state.next_intent || "无"}`
  ).join(`
`), r = e.hotMemories.slice(0, 12).map(
    (c) => `- [${c.kind}/${c.source_type}] ${c.summary}${c.is_fallible ? "（可能带偏见/走样）" : ""}`
  ).join(`
`), a = e.snapshot.rumors.filter((c) => c.status === "latent" || c.status === "ripe").map((c) => `- ${c.rumor_id}[${c.status}] ${c.mutated_text}`).join(`
`), l = f0(e.chat, e.snapshot, e.storyDay), d = [
    "你是「彼方世界」的 Stage 2 幕后世界主脑。",
    "物理隔离铁律：你看不见本轮主角的现场正文与玩家输入；你只负责推演镜头之外的世界与未出场人物。",
    h0[e.chat.switches.autonomy],
    "工作方式：",
    "1. 先在脑中或通过工具（query_memory / inspect_entity / roll_resistance）核查旧账与风险，不要凭空捏造；",
    "2. 高/中风险暗线推进前必须先调用 roll_resistance 掷阻力签，并尊重骰子结果；",
    "3. 允许角色因信息不全而误解、传歪流言，但 witnessed/told 记忆必须带明确来源；",
    "4. 思考完后直接调用 commit_world_delta 一次性提交本轮实质变化（低频信念结晶放进 reflections 字段）；未变化的角色不要无意义改词；",
    "5. 严禁复活已故角色，严禁篡改冻结的 promise.content，严禁写主角现场行为。",
    l
  ].filter(Boolean).join(`

`), u = [
    `【当前权威时刻】${e.storyTime || "未知"}（剧情日:${e.storyDay ?? "未知"}｜剧情序:${e.storyOrder}）`,
    e.worldLore ? `【常驻世界观】
${e.worldLore}` : "",
    `【纯幕后活跃 NPC（${n.length} 人）】
${o || "无"}`,
    s ? `【宏观局势刻度】
${s}` : "",
    i ? `【活跃推进项（承诺/暗线/日程）】
${i}` : "",
    a ? `【活跃传闻】
${a}` : "",
    r ? `【预筛热记忆】
${r}` : "",
    "请开始推演：如已掌握全部信息，可直接调用 commit_world_delta 提交本轮变更；否则先调用查询或阻力工具。"
  ].filter(Boolean).join(`

`);
  return [
    { role: "system", content: d },
    { role: "user", content: u }
  ];
}
function _0(e) {
  const t = [
    {
      type: "function",
      function: {
        name: "query_memory",
        description: "从当前分支可见记忆库中检索旧账（带延迟揭晓防剧透门禁与盲区雷达）。",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "检索关键词或问题" },
            entity_ids: { type: "array", items: { type: "string" }, description: "限定实体 ID" },
            kinds: {
              type: "array",
              items: { type: "string", enum: ["episodic", "rumor", "reflection", "pinned"] }
            },
            sort_by: { type: "string", enum: ["hybrid", "rarity", "diversity"] },
            limit: { type: "integer", minimum: 1, maximum: 15 }
          },
          required: ["query"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "inspect_entity",
        description: "按需精读指定实体的冷档案：完整关系边、历史推进项、组织底线与筹码。",
        parameters: {
          type: "object",
          properties: {
            entity_ids: { type: "array", items: { type: "string" } }
          },
          required: ["entity_ids"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "roll_resistance",
        description: "对中/高风险暗线或冲突行动进行代码随机阻力掷骰，决定成败与摩擦代价。",
        parameters: {
          type: "object",
          properties: {
            actor_id: { type: "string" },
            action: { type: "string" },
            risk_level: { type: "string", enum: ["low", "mid", "high"] }
          },
          required: ["actor_id", "action", "risk_level"]
        }
      }
    }
  ];
  return e != null && e.theaterEnabled && t.push({
    type: "function",
    function: {
      name: "run_backstage_scene",
      description: "每轮最多调用 1 次：拉 2~3 名在世未出场 NPC 进入各自隔离视角的对手戏实演，生成带偏见的主观记忆。",
      parameters: {
        type: "object",
        properties: {
          participant_ids: {
            type: "array",
            items: { type: "string" },
            minItems: 2,
            maxItems: 3
          },
          location: { type: "string" },
          premise: { type: "string" }
        },
        required: ["participant_ids", "location", "premise"]
      }
    }
  }), t.push({
    type: "function",
    function: {
      name: "commit_world_delta",
      description: "提交本轮幕后推演的全部实质变更、手记焦点、一句心声与可选反思信念结晶。",
      parameters: {
        type: "object",
        properties: {
          narrative_note: { type: "string", description: "简明《幕后暗流手记》（给玩家看）" },
          focal_highlights: {
            type: "array",
            items: { type: "string" },
            description: "本轮最有戏剧张力的 1~3 条焦点头条"
          },
          voice_snippets: {
            type: "array",
            items: {
              type: "object",
              properties: { entity_name: { type: "string" }, text: { type: "string" } },
              required: ["entity_name", "text"]
            }
          },
          entity_updates: { type: "array", items: { type: "object" } },
          thread_ops: { type: "array", items: { type: "object" } },
          metric_ops: { type: "array", items: { type: "object" } },
          rumor_ops: { type: "array", items: { type: "object" } },
          disclosure_ops: { type: "array", items: { type: "object" } },
          place_traces: { type: "array", items: { type: "object" } },
          memory_appends: { type: "array", items: { type: "object" } },
          reflections: {
            type: "array",
            items: {
              type: "object",
              properties: {
                entity_id: { type: "string" },
                trigger: { type: "string" },
                insight: { type: "string" }
              },
              required: ["entity_id", "insight"]
            }
          },
          faction_turn_ran: { type: "boolean" }
        },
        required: ["narrative_note"]
      }
    }
  }), t;
}
function g0(e, t, n, s, i, o) {
  const r = i.slice(-8).map(
    (u) => `- [${u.kind}/${u.source_type}] ${u.summary}${u.is_fallible ? "（你深信如此，哪怕可能有误）" : ""}`
  ).join(`
`), a = o.map((u) => `${u.speaker_name}：${u.text}`).join(`
`), l = [
    `你是「${e.name}」。现在是一场离开主角视野的真实对手戏。`,
    `身份：${e.identity_anchor || "未记录"}`,
    e.speech_habit ? `言行习惯：${e.speech_habit}` : "",
    "你只知道你自己的记忆与眼前对方说出口的话；严禁全知读心。",
    '输出一个合法 JSON 对象：{"text":"你的台词与可见动作（80~160字）","private_reflection":"一句只有你自己知道的此刻心思（≤50字）"}'
  ].filter(Boolean).join(`
`), d = [
    `【地点】${t}`,
    `【在场他人】${s.join("、")}`,
    `【眼下缘由】${n}`,
    r ? `【只属于你的记忆】
${r}` : "【只属于你的记忆】暂无特别往事",
    a ? `【刚才的对话】
${a}` : "【对话开场】由你先开口。",
    "请以你的真实口吻回应一拍。"
  ].join(`

`);
  return [
    { role: "system", content: l },
    { role: "user", content: d }
  ];
}
async function la(e, t) {
  const n = t.participants.filter((u) => u.kind === "npc" && u.status !== "deceased").slice(0, 3);
  if (n.length < 2)
    throw new Error("隔离小剧场至少需要 2 名在世 NPC");
  const s = Math.max(1, Math.min(3, t.rounds ?? 2)), i = [], o = { prompt: 0, completion: 0, cached: 0 };
  for (let u = 0; u < s; u++)
    for (const c of n) {
      const h = n.filter((f) => f.entity_id !== c.entity_id).map((f) => f.name), y = t.allMemories.filter(
        (f) => f.owner_ids.includes(c.entity_id) || f.owner_ids.length === 0 && f.source_type === "rumor"
      ), v = g0(
        c,
        t.location,
        t.premise,
        h,
        y,
        i
      ), _ = await e({ messages: v, temperature: 0.7, maxTokens: 420, signal: t.signal });
      o.prompt += _.usage.prompt, o.completion += _.usage.completion, o.cached += _.usage.cached;
      let m = _.content.trim(), p;
      try {
        const f = Ni(_.content);
        typeof f.text == "string" && f.text.trim() && (m = f.text.trim()), typeof f.private_reflection == "string" && f.private_reflection.trim() && (p = f.private_reflection.trim());
      } catch {
      }
      i.push({
        speaker_id: c.entity_id,
        speaker_name: c.name,
        text: m,
        private_reflection: p
      });
    }
  const r = n.map((u) => u.name).join(" × "), a = {
    scene_id: Le("scn"),
    chat_id: t.chatId,
    rev_id: t.revId,
    kind: t.kind,
    title: `${r} · ${t.location}`,
    summary: t.premise,
    focal_highlights: [`[幕间对手戏] ${r} 在 ${t.location}`],
    participant_ids: n.map((u) => u.entity_id),
    location_region_id: null,
    visibility: "public",
    narrative_markdown: i.map((u) => `**${u.speaker_name}**：${u.text}`).join(`

`),
    turns: i,
    created_at: Date.now()
  }, l = [], d = [];
  for (const u of n) {
    const c = [...i].reverse().find((v) => v.speaker_id === u.entity_id), h = n.filter((v) => v.entity_id !== u.entity_id).map((v) => v.name).join("、"), y = c != null && c.private_reflection ? `与${h}在${t.location}谈话后：${c.private_reflection}` : `与${h}在${t.location}围绕「${t.premise}」有过一段交锋`;
    d.push(`${u.name}主观印象：${y}`), l.push({
      memory_id: Le("mem"),
      chat_id: t.chatId,
      kind: "episodic",
      owner_ids: [u.entity_id],
      entity_ids: n.map((v) => v.entity_id),
      concepts: ["幕间对手戏"],
      summary: y.slice(0, 200),
      source_type: "witnessed",
      source_detail: `${t.location}幕间对话（${a.scene_id}）`,
      is_fallible: !0,
      salience: "high",
      pinned: !1,
      locked: !1,
      reveal_order: t.storyOrder,
      created_rev_id: t.revId,
      content_hash: Gt(y),
      story_time: t.storyTime,
      story_day: t.storyDay,
      created_at: Date.now()
    });
  }
  return { scene: a, memories: l, totalUsage: o, summariesForDirector: d };
}
const y0 = { prompt: 0, completion: 0, cached: 0 };
function v0(e) {
  return e.length > 160 ? `${e.slice(0, 160)}…` : e;
}
class b0 {
  constructor(t) {
    it(this, "repo");
    it(this, "events");
    it(this, "llm");
    it(this, "memoryConfig");
    it(this, "onWorldCommitted");
    it(this, "rng");
    it(this, "fetchFn");
    this.repo = t.repo, this.llm = t.llm, this.memoryConfig = t.memoryConfig, this.events = t.eventBus ?? new l0(), this.onWorldCommitted = t.onWorldCommitted, this.rng = t.rng ?? Math.random, this.fetchFn = t.fetchFn;
  }
  setLlmCaller(t) {
    this.llm = t;
  }
  setMemoryConfig(t) {
    this.memoryConfig = t;
  }
  async ensureChat(t, n) {
    const s = await this.repo.getChat(t);
    if (s) return s;
    const i = ly(t, n ?? t);
    return await this.repo.saveChat(i), i;
  }
  async runRound(t) {
    var h, y, v, _;
    const n = Date.now(), s = [], i = await this.ensureChat(t.chatId), o = await this.repo.listRevisions(t.chatId), r = (i.head_rev_id ? o.find((m) => m.rev_id === i.head_rev_id) : void 0) ?? null;
    let a = r;
    if (r && r.floor >= t.floor) {
      const m = vn(o, r.rev_id);
      a = o.filter((f) => m.has(f.rev_id) && f.floor < t.floor).sort((f, x) => x.floor - f.floor)[0] ?? null;
    }
    const l = (a == null ? void 0 : a.snapshot) ?? cy(), d = ((a == null ? void 0 : a.story_order) ?? 0) + 1, u = Le("rev"), c = {
      run_id: Le("run"),
      chat_id: t.chatId,
      rev_id: u,
      floor: t.floor,
      created_at: Date.now(),
      duration_ms: 0,
      stage1_usage: { ...y0 },
      stage2_turns: [],
      memory_mode: "fallback_local",
      degrade_reasons: []
    };
    try {
      (h = t.onProgress) == null || h.call(t, "Stage 1 · 提取现场事实…");
      const m = p0({
        chat: i,
        baseSnapshot: l,
        previousStoryTime: (a == null ? void 0 : a.story_time) ?? "",
        previousStoryDay: (a == null ? void 0 : a.story_day) ?? null,
        latestReply: t.latestReply,
        userInput: t.userInput ?? "",
        worldLore: t.worldLore
      }), p = await this.llm({
        messages: m,
        temperature: 0.2,
        signal: t.signal
      });
      c.stage1_usage = p.usage;
      const f = ay.parse(Ni(p.content)), x = Kw(f.story_time, (a == null ? void 0 : a.story_time) ?? "");
      x.note && s.push(x.note);
      const F = Bw(x.storyTime, (a == null ? void 0 : a.story_day) ?? null), B = {
        chatId: t.chatId,
        revId: u,
        floor: t.floor,
        storyTime: x.storyTime,
        storyDay: F,
        storyOrder: d,
        stanceEnabled: i.switches.stance,
        physiologyEnabled: i.switches.physiology,
        rng: this.rng
      }, k = Gw(l, f, B);
      s.push(...k.notes);
      const z = {
        rev_id: u,
        chat_id: t.chatId,
        floor: t.floor,
        swipe_id: t.swipeId,
        parent_rev_id: (a == null ? void 0 : a.rev_id) ?? null,
        story_time: x.storyTime,
        story_day: F,
        story_order: d,
        floor_content_hash: Gt(t.latestReply),
        player_region_id: k.playerRegionId,
        stage1_ok: !0,
        stage2_status: "skipped",
        created_at: Date.now(),
        snapshot: k.snapshot
      };
      await this.repo.upsertMemories(k.memories), await this.repo.saveRevision(z, !0);
      for (const oe of k.missedThreadIds) {
        const se = k.snapshot.threads.find((Z) => Z.thread_id === oe);
        this.events.emit("thread:missed", {
          chatId: t.chatId,
          revId: u,
          threadId: oe,
          outcome: (se == null ? void 0 : se.result) ?? ""
        });
      }
      const L = new Set(f.presence_map.map((oe) => oe.name)), W = k.snapshot.entities.filter(
        (oe) => oe.kind === "npc" && oe.status === "active" && !L.has(oe.name)
      ), ne = W.map((oe) => oe.entity_id), ue = new Set(ne);
      let ie = z, we = null;
      const st = k.snapshot.entities.some((oe) => oe.kind !== "npc" && oe.status === "active") || k.snapshot.threads.some(
        (oe) => oe.kind !== "promise" && (oe.status === "active" || oe.status === "incubating" || oe.status === "converging")
      );
      if (ne.length === 0 && !st)
        s.push("无纯幕后角色或活跃宏观线，跳过 Stage 2");
      else
        try {
          const oe = vn([...o, z], u), se = await this.repo.listMemories(t.chatId, {
            revIds: oe,
            maxRevealOrder: d
          }), Z = await aa({
            chatId: t.chatId,
            repo: this.repo,
            allMemories: se,
            disclosureEdges: k.snapshot.disclosure_edges,
            request: {
              query: W.map((ve) => `${ve.name} ${ve.state.next_intent}`).join(" "),
              entity_ids: ne,
              limit: 10,
              max_order: d,
              ancestor_rev_ids: oe
            },
            config: this.memoryConfig,
            fetchFn: this.fetchFn,
            signal: t.signal
          });
          c.memory_mode = Z.mode, c.degrade_reasons.push(...Z.degrade_reasons);
          const A = m0({
            chat: i,
            snapshot: k.snapshot,
            storyTime: x.storyTime,
            storyDay: F,
            storyOrder: d,
            offscreenNpcIds: ne,
            hotMemories: Z.hits.map((ve) => ve.memory),
            worldLore: t.worldLore
          }), $e = _0({ theaterEnabled: i.switches.backstage_theater }), me = i.switches.max_turns;
          let Te = !1, de = null;
          for (let ve = 1; ve <= me; ve++) {
            (y = t.onProgress) == null || y.call(t, `Stage 2 · 幕后主脑思考 (${ve}/${me})…`);
            const Ee = ve === me;
            Ee && ve > 1 && A.push({
              role: "user",
              content: "已到达最后一轮，请立即停止调用查询工具，直接输出一个合法的 commit_world_delta JSON 对象以结束本轮。"
            });
            const ii = Date.now(), He = await this.llm({
              messages: A,
              tools: $e,
              tool_choice: Ee ? "none" : "auto",
              temperature: 0.45,
              signal: t.signal
            }), Qt = Date.now() - ii;
            if (!He.tool_calls.length) {
              if (He.content.trim())
                try {
                  de = Vr.parse(Ni(He.content));
                } catch {
                  s.push(`Stage 2 第 ${ve} 轮未提交结构化 delta`);
                }
              c.stage2_turns.push({
                turn: ve,
                kind: Ee ? "final_forced" : "final",
                llm_ms: Qt,
                tool_ms: 0,
                usage: He.usage,
                calls: []
              });
              break;
            }
            A.push({
              role: "assistant",
              content: He.content || null,
              tool_calls: He.tool_calls
            });
            const ls = Date.now(), Ft = [];
            for (const cs of He.tool_calls) {
              const g = cs.function.name, $ = cs.function.arguments || "{}", S = Date.now();
              let O = {};
              try {
                O = JSON.parse($);
              } catch {
                O = {};
              }
              let C = "", T = "";
              if (g === "query_memory") {
                const R = await aa({
                  chatId: t.chatId,
                  repo: this.repo,
                  allMemories: se,
                  disclosureEdges: k.snapshot.disclosure_edges,
                  request: {
                    query: String(O.query ?? ""),
                    entity_ids: Array.isArray(O.entity_ids) ? O.entity_ids : void 0,
                    kinds: Array.isArray(O.kinds) ? O.kinds : void 0,
                    sort_by: O.sort_by === "rarity" || O.sort_by === "diversity" ? O.sort_by : "hybrid",
                    limit: typeof O.limit == "number" ? O.limit : 8,
                    max_order: d,
                    ancestor_rev_ids: oe
                  },
                  config: this.memoryConfig,
                  fetchFn: this.fetchFn,
                  signal: t.signal
                });
                R.degrade_reasons.length && c.degrade_reasons.push(...R.degrade_reasons), C = [...R.hits.map(
                  (M) => `- [${M.memory.kind}/${M.memory.source_type}] (${M.memory.story_time}) ${M.memory.summary}`
                ), R.radar].join(`
`), T = `命中 ${R.hits.length} 条 (${R.mode})`;
              } else if (g === "run_backstage_scene")
                if (!i.switches.backstage_theater)
                  C = JSON.stringify({ error: "隔离小剧场开关未开启" }), T = "未开启";
                else if (Te)
                  C = JSON.stringify({ error: "本轮自动小剧场额度已用尽（硬限 1 场）" }), T = "超出单轮硬限";
                else {
                  const N = (Array.isArray(O.participant_ids) ? O.participant_ids : []).map(
                    (M) => k.snapshot.entities.find(
                      (E) => E.kind === "npc" && E.status !== "deceased" && (E.entity_id === M || E.name === M)
                    )
                  ).filter((M) => !!M);
                  if (N.length < 2)
                    C = JSON.stringify({ error: "至少需要 2 名在世 NPC" }), T = "人数不足";
                  else {
                    Te = !0;
                    const M = await la(this.llm, {
                      chatId: t.chatId,
                      revId: u,
                      storyTime: x.storyTime,
                      storyDay: F,
                      storyOrder: d,
                      location: String(O.location ?? "未知地点"),
                      premise: String(O.premise ?? "私下会面"),
                      kind: "backstage_theater",
                      participants: N,
                      allMemories: se,
                      signal: t.signal
                    });
                    await this.repo.saveScene(M.scene), await this.repo.upsertMemories(M.memories), se.push(...M.memories), C = M.summariesForDirector.join(`
`), T = `实演 ${((v = M.scene.turns) == null ? void 0 : v.length) ?? 0} 拍`;
                  }
                }
              else if (g === "inspect_entity") {
                const N = (Array.isArray(O.entity_ids) ? O.entity_ids : []).map((M) => {
                  const E = k.snapshot.entities.find(
                    (K) => K.entity_id === M || K.name === M
                  );
                  return E ? {
                    entity_id: E.entity_id,
                    name: E.name,
                    kind: E.kind,
                    status: E.status,
                    doctrine: E.doctrine,
                    leverage: E.leverage,
                    state: E.state,
                    threads: k.snapshot.threads.filter((K) => K.owner_id === E.entity_id),
                    relations: k.snapshot.relations.filter(
                      (K) => K.from_id === E.entity_id || K.to_id === E.entity_id
                    )
                  } : { id: M, error: "未找到实体" };
                });
                C = JSON.stringify(N), T = `精读 ${N.length} 个实体`;
              } else if (g === "roll_resistance") {
                const R = O.risk_level === "high" || O.risk_level === "low" ? O.risk_level : "mid", N = Vw(
                  String(O.actor_id ?? ""),
                  String(O.action ?? ""),
                  R,
                  this.rng
                );
                C = JSON.stringify(N), T = `${N.outcome} (${N.roll})`;
              } else if (g === "commit_world_delta")
                try {
                  de = Vr.parse(O), C = JSON.stringify({ ok: !0 }), T = "已接收变更集";
                } catch (R) {
                  C = JSON.stringify({
                    ok: !1,
                    error: R instanceof Error ? R.message : "参数校验失败"
                  }), T = "校验失败";
                }
              else
                C = JSON.stringify({ error: `未知工具: ${g}` }), T = "未知工具";
              A.push({ role: "tool", tool_call_id: cs.id, content: C }), Ft.push({
                name: g,
                args_preview: v0($),
                summary: T,
                ms: Date.now() - S
              });
            }
            if (c.stage2_turns.push({
              turn: ve,
              kind: de ? "final" : "tools",
              llm_ms: Qt,
              tool_ms: Date.now() - ls,
              usage: He.usage,
              calls: Ft
            }), de) break;
          }
          if (de) {
            const ve = Yw(k.snapshot, de, {
              ...B,
              allowedOffscreenIds: ue
            });
            s.push(...ve.notes), ie = {
              ...z,
              stage2_status: "ok",
              snapshot: ve.snapshot
            }, await this.repo.upsertMemories(ve.memories), await this.repo.saveRevision(ie, !0), (de.narrative_note.trim() || de.focal_highlights.length) && (we = {
              scene_id: Le("scn"),
              chat_id: t.chatId,
              rev_id: u,
              kind: "round_note",
              title: `第 ${t.floor} 楼 · ${x.storyTime || "幕后手记"}`,
              summary: de.focal_highlights[0] ?? de.narrative_note.slice(0, 60),
              focal_highlights: de.focal_highlights.slice(0, 3),
              participant_ids: ne.slice(0, 8),
              location_region_id: k.playerRegionId,
              visibility: "public",
              narrative_markdown: de.narrative_note.trim(),
              created_at: Date.now()
            }, await this.repo.saveScene(we));
            for (const Ee of ve.revealedEdges)
              this.events.emit("secret:revealed", {
                chatId: t.chatId,
                revId: u,
                edgeId: Ee.edge_id,
                subject: Ee.subject_id,
                object: Ee.object_id
              });
          } else
            ie = { ...z, stage2_status: "degraded" }, await this.repo.saveRevision(ie, !0), c.degrade_reasons.push("Stage 2 未产出有效 commit_world_delta");
        } catch (oe) {
          const se = oe instanceof Error ? oe.message : String(oe);
          s.push(`Stage 2 降级（Stage 1 已保底）: ${se}`), c.degrade_reasons.push(`Stage 2 失败: ${se}`), ie = { ...z, stage2_status: "degraded" }, await this.repo.saveRevision(ie, !0);
        }
      return c.duration_ms = Date.now() - n, await this.repo.saveRunTrace(c), await ((_ = this.onWorldCommitted) == null ? void 0 : _.call(this, ie)), this.events.emit("round:committed", {
        chatId: t.chatId,
        revId: ie.rev_id,
        floor: ie.floor,
        storyTime: ie.story_time,
        highlights: ie.snapshot.last_round_highlights
      }), { revision: ie, trace: c, scene: we, notes: s };
    } catch (m) {
      throw c.duration_ms = Date.now() - n, c.error = m instanceof Error ? m.message : String(m), await this.repo.saveRunTrace(c), m;
    }
  }
  // ── 极简指针回滚操作（删楼 / 切 Swipe / 编辑回退 / 单人撤销） ──
  async rollbackFloorDelete(t, n) {
    var r;
    const s = await this.repo.getChat(t);
    if (!s || !s.head_rev_id) return null;
    const i = await this.repo.listRevisions(t), o = pf(i, s.head_rev_id, n);
    return s.head_rev_id = (o == null ? void 0 : o.rev_id) ?? null, s.updated_at = Date.now(), await this.repo.saveChat(s), o && await ((r = this.onWorldCommitted) == null ? void 0 : r.call(this, o)), o;
  }
  async switchSwipe(t, n, s) {
    var r;
    const i = await this.repo.getChat(t);
    if (!i) return null;
    const o = await this.repo.findRevisionByFloorSwipe(t, n, s);
    return o ? (i.head_rev_id = o.rev_id, i.updated_at = Date.now(), await this.repo.saveChat(i), await ((r = this.onWorldCommitted) == null ? void 0 : r.call(this, o)), o) : null;
  }
  async invalidateEditedFloor(t, n, s) {
    var a, l;
    const i = await this.repo.getChat(t);
    if (!i || !i.head_rev_id) return { target: null, invalidated: !1 };
    const o = await this.repo.listRevisions(t), r = mf(o, i.head_rev_id, n, s);
    return r.invalidated && (i.head_rev_id = ((a = r.target) == null ? void 0 : a.rev_id) ?? null, i.updated_at = Date.now(), await this.repo.saveChat(i), r.target && await ((l = this.onWorldCommitted) == null ? void 0 : l.call(this, r.target))), r;
  }
  async undoEntityInHead(t, n) {
    var d;
    const s = await this.repo.getChat(t);
    if (!(s != null && s.head_rev_id)) return null;
    const i = await this.repo.getRevision(s.head_rev_id);
    if (!(i != null && i.parent_rev_id)) return null;
    const o = await this.repo.getRevision(i.parent_rev_id), r = o == null ? void 0 : o.snapshot.entities.find((u) => u.entity_id === n);
    if (!r) return null;
    const a = i.snapshot.entities.map(
      (u) => u.entity_id === n ? structuredClone(r) : u
    ), l = {
      ...i,
      snapshot: { ...i.snapshot, entities: a }
    };
    return await this.repo.saveRevision(l, !1), await ((d = this.onWorldCommitted) == null ? void 0 : d.call(this, l)), l;
  }
  /** 玩家按需手动触发「展开这一幕」（不篡改世界热状态） */
  async expandSceneOnDemand(t) {
    const n = await this.repo.getChat(t.chatId);
    if (!(n != null && n.head_rev_id)) throw new Error("尚无可用修订版");
    const s = await this.repo.getRevision(n.head_rev_id);
    if (!s) throw new Error("找不到当前修订版");
    const i = t.participantIds.map(
      (d) => s.snapshot.entities.find(
        (u) => u.kind === "npc" && u.status !== "deceased" && (u.entity_id === d || u.name === d)
      )
    ).filter((d) => !!d), o = await this.repo.listRevisions(t.chatId), r = vn(o, s.rev_id), a = await this.repo.listMemories(t.chatId, {
      revIds: r,
      maxRevealOrder: s.story_order
    }), l = await la(this.llm, {
      chatId: t.chatId,
      revId: s.rev_id,
      storyTime: s.story_time,
      storyDay: s.story_day,
      storyOrder: s.story_order,
      location: t.location || "某处",
      premise: t.premise || "私下相遇",
      kind: "on_demand_theater",
      participants: i,
      allMemories: a,
      signal: t.signal
    });
    return await this.repo.saveScene(l.scene), l.scene;
  }
  /** 人物卡片手动微调（头像 / 恋爱标记 / 情感倾向 / 锁定字段 / 休眠已故） */
  async updateEntityPatch(t, n, s) {
    var l;
    const i = await this.repo.getChat(t);
    if (!(i != null && i.head_rev_id)) return null;
    const o = await this.repo.getRevision(i.head_rev_id);
    if (!o) return null;
    const r = o.snapshot.entities.map(
      (d) => d.entity_id === n ? { ...d, ...s } : d
    ), a = {
      ...o,
      snapshot: { ...o.snapshot, entities: r }
    };
    return await this.repo.saveRevision(a, !1), await ((l = this.onWorldCommitted) == null ? void 0 : l.call(this, a)), a;
  }
  async clearProactiveReach(t, n) {
    var a;
    const s = await this.repo.getChat(t);
    if (!(s != null && s.head_rev_id)) return null;
    const i = await this.repo.getRevision(s.head_rev_id);
    if (!i) return null;
    const o = i.snapshot.entities.map(
      (l) => l.entity_id === n ? { ...l, state: { ...l.state, proactive_reach: null } } : l
    ), r = {
      ...i,
      snapshot: { ...i.snapshot, entities: o }
    };
    return await this.repo.saveRevision(r, !1), await ((a = this.onWorldCommitted) == null ? void 0 : a.call(this, r)), r;
  }
  async toggleMemoryFlag(t, n, s) {
    const o = (await this.repo.listMemories(t)).find((r) => r.memory_id === n);
    o && await this.repo.upsertMemories([{ ...o, ...s }]);
  }
  async toggleDisclosureLock(t, n) {
    const s = await this.repo.getChat(t);
    if (!(s != null && s.head_rev_id)) return null;
    const i = await this.repo.getRevision(s.head_rev_id);
    if (!i) return null;
    const o = i.snapshot.disclosure_edges.map(
      (a) => a.edge_id === n ? { ...a, locked: !a.locked } : a
    ), r = {
      ...i,
      snapshot: { ...i.snapshot, disclosure_edges: o }
    };
    return await this.repo.saveRevision(r, !1), r;
  }
}
const mn = "【彼方世界】";
function ws(e, t) {
  const n = /* @__PURE__ */ new Set([e.name, ...e.aliases]);
  for (const s of t.snapshot.disclosure_edges)
    if (!(s.reveal_order > t.story_order)) {
      if (s.subject_id === e.entity_id) {
        const i = t.snapshot.entities.find((o) => o.entity_id === s.object_id);
        i && n.add(i.name);
      } else if (s.object_id === e.entity_id) {
        const i = t.snapshot.entities.find((o) => o.entity_id === s.subject_id);
        i && n.add(i.name);
      }
    }
  return [...n].filter(Boolean);
}
function w0(e, t) {
  var u;
  const n = e.snapshot, s = [], i = n.entities.filter((c) => c.kind === "npc" && c.status === "active"), o = n.entities.find((c) => c.entity_id === e.player_region_id), r = n.rumors.filter(
    (c) => c.visibility === "public" && c.status === "ripe" && (c.channels.length === 0 || e.player_region_id !== null && c.channels.includes(e.player_region_id))
  ), a = n.metrics.filter((c) => c.visibility === "public"), l = [];
  if (e.story_time && l.push(`时刻：${e.story_time}`), o && l.push(`所在：${o.name}`), a.length > 0 && l.push(
    "局势：" + a.map((c) => `${c.name}(${c.value}/${c.trend})`).join("；")
  ), r.length > 0 && l.push("传闻：" + r.map((c) => c.mutated_text).join("；")), i.length > 0) {
    l.push("众人近况：");
    for (const c of i) {
      const h = [
        c.name,
        c.state.location_detail || "位置未明",
        c.state.doing || "静处",
        c.state.next_intent ? `拟:${c.state.next_intent}` : "",
        c.state.afterglow_note ? `(${c.state.afterglow_note})` : ""
      ].filter(Boolean);
      l.push(`- ${h.join("｜")}`);
    }
  }
  l.length > 0 && s.push({
    id: "overview",
    comment: `${mn}世界与众人概览`,
    keys: [],
    constant: !0,
    content: l.join(`
`),
    role: "overview"
  });
  for (const c of i) {
    const h = n.relations.find((f) => f.from_id === c.entity_id && f.to_id === "PLAYER"), y = n.threads.filter(
      (f) => f.kind === "promise" && f.owner_id === c.entity_id && f.status === "active" && f.visibility === "public"
    ), v = [
      `【${c.name}】${c.identity_anchor || ""}`,
      c.speech_habit ? `言行：${c.speech_habit}` : "",
      `位置：${c.state.location_detail || "未知"}`,
      `在做：${c.state.doing || "未记录"}`,
      `状态：${c.state.mood_state || "平静"}`,
      c.state.next_intent ? `打算：${c.state.next_intent}` : "",
      c.state.injury_stamina ? `身体：${c.state.injury_stamina}` : "",
      c.state.attire_items ? `随身：${c.state.attire_items}` : "",
      c.romance_enabled && (h != null && h.affection_stage) ? `关系：${h.formal_title ? `${h.formal_title}·` : ""}${h.affection_stage}` : h != null && h.stance_stage ? `立场：${h.stance_stage}` : "",
      // 生理监测防全知：未确认孕期绝不透出给主 AI
      t != null && t.physiologyEnabled && ((u = c.physiology) != null && u.applicable) && c.physiology.phase ? c.physiology.conception_day != null && c.physiology.awareness !== "已确认" ? "" : `生理：${c.physiology.phase}` : "",
      y.length > 0 ? `未了约定：${y.map((f) => f.content).join("；")}` : ""
    ].filter(Boolean);
    s.push({
      id: `detail:${c.entity_id}`,
      comment: `${mn}人物明细·${c.name}`,
      keys: ws(c, e),
      constant: !1,
      content: v.join(`
`),
      role: "detail"
    });
    const _ = e.floor - c.last_mentioned_floor, m = e.story_day !== null && c.last_mentioned_day !== null ? e.story_day - c.last_mentioned_day : 0;
    if ((_ >= ((t == null ? void 0 : t.reunionFloorGap) ?? 10) || m >= ((t == null ? void 0 : t.reunionDayGap) ?? 5)) && (c.state.afterglow_note || y.length > 0)) {
      const f = [
        `【阔别重逢·${c.name}】距上次交集已过 ${m > 0 ? `${m} 天` : `${_} 楼`}`,
        c.state.afterglow_note ? `期间变化：${c.state.afterglow_note}` : "",
        y.length > 0 ? `旧约未了：${y.map((x) => x.content).join("；")}` : ""
      ].filter(Boolean);
      s.push({
        id: `reunion:${c.entity_id}`,
        comment: `${mn}阔别重逢·${c.name}`,
        keys: ws(c, e),
        constant: !1,
        content: f.join(`
`),
        role: "reunion"
      });
    }
  }
  const d = /* @__PURE__ */ new Map();
  for (const c of n.place_traces) {
    if (c.expires_day !== null && e.story_day !== null && c.expires_day < e.story_day)
      continue;
    const h = d.get(c.place_key) ?? [];
    h.push(c.description), d.set(c.place_key, h);
  }
  for (const [c, h] of d)
    s.push({
      id: `trace:${c}`,
      comment: `${mn}场所痕迹·${c}`,
      keys: [c],
      constant: !1,
      content: `【${c}·可观察迹象】
${h.map((y) => `- ${y}`).join(`
`)}`,
      role: "trace"
    });
  for (const c of n.entities)
    c.kind === "npc" && (c.status === "deceased" ? s.push({
      id: `archive:${c.entity_id}`,
      comment: `${mn}已故档案·${c.name}`,
      keys: ws(c, e),
      constant: !1,
      content: [
        `【已故档案】${c.name}`,
        `生前：${c.identity_anchor || "未记录"}`,
        `死亡时间：${c.deceased_at || "未知"}`,
        `死因：${c.deceased_reason || "未知"}`
      ].join(`
`),
      role: "archive"
    }) : (c.status === "sleeping_auto" || c.status === "sleeping_manual") && s.push({
      id: `archive:${c.entity_id}`,
      comment: `${mn}冷档案·${c.name}`,
      keys: ws(c, e),
      constant: !1,
      content: `【久未出场·${c.name}】${c.identity_anchor}（上次见于第 ${c.last_mentioned_floor} 楼）`,
      role: "archive"
    }));
  return s;
}
function ca() {
  if (document.getElementById("elsewhere-world-root")) return;
  const e = new Ew(), t = new b0({
    repo: e,
    llm: jn(Ec()),
    memoryConfig: Oc(),
    onWorldCommitted: async (s) => {
      try {
        const i = await e.getChat(s.chat_id);
        await gy(
          w0(s, {
            physiologyEnabled: (i == null ? void 0 : i.switches.physiology) ?? !1
          })
        );
      } catch (i) {
        console.warn("[彼方世界] 写入世界书失败（已跳过）:", i);
      }
    }
  });
  globalThis.ElsewhereWorld = {
    api: c0(e),
    events: t.events,
    engine: t
  };
  const n = document.createElement("div");
  n.id = "elsewhere-world-root", document.body.appendChild(n), cf(kw, { engine: t }).mount(n), console.info("[彼方世界] 扩展已加载");
}
document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", ca, { once: !0 }) : ca();
