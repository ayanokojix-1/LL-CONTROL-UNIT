// Applies the theme picked in Settings → This device before the page is drawn (no white flash).
// A separate file because the site's security policy blocks inline scripts.
try {
    const theme = JSON.parse(localStorage.getItem("llcu.prefs") || "{}").theme;
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
} catch {
    // no saved theme: follow the device
}
