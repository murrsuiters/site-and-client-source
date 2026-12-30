// Reggie's Client launcher: a small desktop window (Go + Wails) that opens the site and keeps the window's size and place.
//
// The window is the system's own web view (WebView2 on Windows, WebKit on macOS and Linux). It first shows an embedded splash page
// (splash.html), which checks that the site answers and then moves on to it, or says the site can't be reached and offers a retry.
// The game itself runs in the site, as in a browser: nothing of it lives here, so a site update is an update of the game.
//
// launcher.json (next to the program, or in the user's config folder under "ReggiesClient"):
//
//	{ "site": "https://reggies-client.com", "game": 1, "width": 1280, "height": 720, "webviewArgs": "" }
//
// "game": a place id to open at once (/play/<id>) instead of the site's home page. "webviewArgs": extra browser arguments for WebView2
// (Windows), e.g. "--enable-unsafe-webgpu".
package main

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
)

//go:embed splash.html
var splashHTML string

const (
	appName     = "Reggie's Client"
	defaultSite = "https://reggies-client.com"
)

// Config is launcher.json.
type Config struct {
	Site        string `json:"site"`
	Game        int    `json:"game"`
	Width       int    `json:"width"`
	Height      int    `json:"height"`
	WebviewArgs string `json:"webviewArgs"`
}

func configDirs() []string {
	var dirs []string
	if exe, err := os.Executable(); err == nil {
		dirs = append(dirs, filepath.Dir(exe))
	}
	if dir, err := os.UserConfigDir(); err == nil {
		dirs = append(dirs, filepath.Join(dir, "ReggiesClient"))
	}
	return dirs
}

func loadConfig() Config {
	cfg := Config{Site: defaultSite, Width: 1280, Height: 720}
	for _, dir := range configDirs() {
		data, err := os.ReadFile(filepath.Join(dir, "launcher.json"))
		if err != nil {
			continue
		}
		var given Config
		if json.Unmarshal(data, &given) != nil {
			continue
		}
		if given.Site != "" {
			cfg.Site = given.Site
		}
		if given.Game > 0 {
			cfg.Game = given.Game
		}
		if given.Width >= 640 {
			cfg.Width = given.Width
		}
		if given.Height >= 480 {
			cfg.Height = given.Height
		}
		cfg.WebviewArgs = given.WebviewArgs
		break
	}
	if site := os.Getenv("REGGIE_SITE"); site != "" {
		cfg.Site = site
	}
	// Only a plain http(s) address (a typo or a file path in the config would open something else).
	if u, err := url.Parse(cfg.Site); err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		cfg.Site = defaultSite
	}
	cfg.Site = strings.TrimRight(cfg.Site, "/")
	return cfg
}

// target is where the splash sends the window once the site answers.
func (c Config) target() string {
	if c.Game > 0 {
		return fmt.Sprintf("%s/play/%d", c.Site, c.Game)
	}
	return c.Site + "/"
}

func main() {
	cfg := loadConfig()
	app := NewApp(cfg)
	if cfg.WebviewArgs != "" && os.Getenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") == "" {
		os.Setenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", cfg.WebviewArgs)
	}
	width, height := cfg.Width, cfg.Height
	if st := app.loadState(); st.Width >= 640 && st.Height >= 480 {
		width, height = st.Width, st.Height
	}
	page := strings.NewReplacer("__SITE__", cfg.Site, "__TARGET__", cfg.target(), "__NAME__", appName).Replace(splashHTML)
	err := wails.Run(&options.App{
		Title:     appName,
		Width:     width,
		Height:    height,
		MinWidth:  900,
		MinHeight: 560,
		// The site's own dark background, so a window that is still loading doesn't flash white.
		BackgroundColour: &options.RGBA{R: 11, G: 11, B: 13, A: 255},
		AssetServer: &assetserver.Options{
			Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/html; charset=utf-8")
				w.Header().Set("Cache-Control", "no-store")
				_, _ = w.Write([]byte(page))
			}),
		},
		SingleInstanceLock: &options.SingleInstanceLock{UniqueId: "com.reggies-client.launcher", OnSecondInstanceLaunch: app.secondInstance},
		Bind:               []interface{}{app},
		OnStartup:          app.startup,
		OnBeforeClose:      app.beforeClose,
		Windows: &windows.Options{
			Theme:                windows.Dark,
			BackdropType:         windows.None,
			DisablePinchZoom:     true,
			IsZoomControlEnabled: false,
		},
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "launcher:", err)
		os.Exit(1)
	}
}
