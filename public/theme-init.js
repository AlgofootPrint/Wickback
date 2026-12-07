// Applies a saved light theme before first paint (external file so the CSP can stay script-src 'self').
try {
  if (localStorage.getItem("tripwire.theme") === "light" && !/rehearse/.test(location.pathname) && location.hash) document.documentElement.dataset.theme = "light";
} catch (e) {}
