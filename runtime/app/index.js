// Moggtify page – a Spicetify custom app.
//
// This file only gives Moggtify a route (/moggtify) and an icon in Spotify's
// top bar, next to the Marketplace. Everything on the page is drawn by the
// Moggtify runtime (moggtify.js), so a Moggtify update never needs a new
// copy of this file.

const { React: react } = Spicetify;

function MoggtifyPage() {
  const ref = react.useRef(null);
  react.useEffect(() => {
    let stopped = false;
    let timer = 0;
    let tries = 0;
    const mount = () => {
      if (stopped) return;
      const M = window.Moggtify;
      if (M && M.page && ref.current) { M.page.mount(ref.current); return; }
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
  return react.createElement("div", { ref, id: "moggtify-page", className: "mogg-page-host" });
}

// Spicetify mounts the value of render() in Spotify's main view.
function render() {
  return react.createElement(MoggtifyPage, null);
}
