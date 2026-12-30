package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// App keeps the window's size and place between runs (state.json in the user's config folder).
type App struct {
	ctx context.Context
	cfg Config
}

// WindowState is what is kept.
type WindowState struct {
	Width     int  `json:"width"`
	Height    int  `json:"height"`
	X         int  `json:"x"`
	Y         int  `json:"y"`
	Maximised bool `json:"maximised"`
}

func NewApp(cfg Config) *App { return &App{cfg: cfg} }

func (a *App) statePath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "ReggiesClient", "state.json")
}

func (a *App) loadState() WindowState {
	var st WindowState
	if p := a.statePath(); p != "" {
		if data, err := os.ReadFile(p); err == nil {
			_ = json.Unmarshal(data, &st)
		}
	}
	return st
}

func (a *App) saveState(st WindowState) {
	p := a.statePath()
	if p == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return
	}
	if data, err := json.Marshal(st); err == nil {
		_ = os.WriteFile(p+".tmp", data, 0o644)
		_ = os.Rename(p+".tmp", p)
	}
}

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	if st := a.loadState(); st.Width >= 640 && st.Height >= 480 {
		// (a window left on a screen that is gone is put back at the default place)
		if st.X >= -50 && st.Y >= -50 && st.X < 8000 && st.Y < 5000 {
			runtime.WindowSetPosition(ctx, st.X, st.Y)
		}
		if st.Maximised {
			runtime.WindowMaximise(ctx)
		}
	}
}

// beforeClose keeps the size and place (false: go on and close).
func (a *App) beforeClose(ctx context.Context) bool {
	st := WindowState{Maximised: runtime.WindowIsMaximised(ctx)}
	if !st.Maximised && !runtime.WindowIsFullscreen(ctx) {
		st.Width, st.Height = runtime.WindowGetSize(ctx)
		st.X, st.Y = runtime.WindowGetPosition(ctx)
	} else {
		old := a.loadState()
		st.Width, st.Height, st.X, st.Y = old.Width, old.Height, old.X, old.Y
	}
	a.saveState(st)
	return false
}

// secondInstance: starting the launcher again brings the first one to the front.
func (a *App) secondInstance(_ options.SecondInstanceData) {
	if a.ctx == nil {
		return
	}
	runtime.WindowUnminimise(a.ctx)
	runtime.Show(a.ctx)
	runtime.WindowSetAlwaysOnTop(a.ctx, true)
	runtime.WindowSetAlwaysOnTop(a.ctx, false)
}

// Reachable is what the splash page asks (the page can't: the site answers with Cross-Origin-Resource-Policy, which a fetch from this
// page's own origin may not read): does the site answer, with anything but a server error.
func (a *App) Reachable() bool {
	client := &http.Client{Timeout: 6 * time.Second}
	resp, err := client.Get(a.cfg.Site + "/manifest.json")
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	return resp.StatusCode < 500
}
