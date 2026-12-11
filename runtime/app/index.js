// Moggtify page – a Spicetify custom app.
//
// This file only gives Moggtify a route (/moggtify) and an icon in Spotify's
// top bar, next to the Marketplace. Everything on the page is drawn by the
// Moggtify runtime (moggtify.js), so a Moggtify update rarely needs a new
// copy of this file.
//
// It also hosts other custom apps inside the page (the Marketplace tab):
// moggtify.js hands over a DOM node and a React component, and this page
// renders the component there through a portal. A portal keeps Spotify's
// React context, so the embedded app works exactly like on its own page.

const { React: react, ReactDOM: reactDOM } = Spicetify;

class EmbedGuard extends react.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error) {
    try { if (this.props.onError) this.props.onError(error); } catch (_) {}
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function MoggtifyPage() {
  const ref = react.useRef(null);
  const [embed, setEmbed] = react.useState(null); // { node, component, key, onError }
  react.useEffect(() => {
    let stopped = false;
    let timer = 0;
    let tries = 0;
    const host = {
      portals: !!(reactDOM && reactDOM.createPortal),
      embed: (e) => { if (!stopped) setEmbed(e && e.node && typeof e.component === "function" ? e : null); },
    };
    const mount = () => {
      if (stopped) return;
      const M = window.Moggtify;
      if (M && M.page && ref.current) { M.page.mount(ref.current, host); return; }
      if (++tries > 200) { if (ref.current) ref.current.textContent = "Moggtify didn't load. Open the Moggtify app and click Repair."; return; }
      timer = setTimeout(mount, 50);
    };
    mount();
    return () => {
      stopped = true;
      clearTimeout(timer);
      const M = window.Moggtify;
      if (M && M.page) M.page.unmount(ref.current);
    };
  }, []);
  const portal = embed && reactDOM && reactDOM.createPortal && embed.node.isConnected
    ? reactDOM.createPortal(react.createElement(EmbedGuard, { key: embed.key, onError: embed.onError }, react.createElement(embed.component, null)), embed.node)
    : null;
  return react.createElement(react.Fragment, null,
    react.createElement("div", { ref, id: "moggtify-page", className: "mogg-page-host" }),
    portal);
}

// Spicetify mounts the value of render() in Spotify's main view.
function render() {
  return react.createElement(MoggtifyPage, null);
}
