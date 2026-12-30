//! Runs one server Script against a place in the Rust runtime and prints
//! what the scripts log (tools/test-datastore.mjs with GAME_ENGINE=rust).
//!
//!     run-script <place file> <script.luau> [--data <datastores.json>] [--until <text>] [--seconds <n>]
//!
//! The place is read as it is (no preparation); the script runs in
//! Workspace as the server's own scripts do; the VM steps until a log
//! line holds `--until` (or an error), or the time is up. DataStores go to
//! `--data` (else memory) and are saved before it ends.

use rbx_scripts::vm::{Natives, Vm};
use rbx_scripts::Runtime;
use std::cell::RefCell;
use std::rc::Rc;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let arg = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let (Some(place_path), Some(script_path)) = (args.get(1), args.get(2)) else {
        eprintln!("usage: run-script <place file> <script.luau> [--data <file>] [--until <text>] [--seconds <n>]");
        std::process::exit(2);
    };
    let until = arg("--until");
    let seconds: f64 = arg("--seconds").and_then(|s| s.parse().ok()).unwrap_or(10.0);
    let place = rbx_place::read_file(place_path, &Default::default()).unwrap_or_else(|e| {
        eprintln!("{place_path}: {e}");
        std::process::exit(2)
    });
    let source = std::fs::read_to_string(script_path).unwrap_or_else(|e| {
        eprintln!("{script_path}: {e}");
        std::process::exit(2)
    });
    let mut model = rbx_model::DataModel::new(std::sync::Arc::new(place));
    model.start_recording();
    let api = Rc::new(rbx_scripts::api::Api::load().unwrap_or_else(|e| {
        eprintln!("{e}");
        std::process::exit(2)
    }));
    let now = || std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0);
    let mut runtime = Runtime::new(api, None, arg("--data").map(Into::into), now());
    let lines: Rc<RefCell<Vec<String>>> = Rc::default();
    let sink = lines.clone();
    runtime.log = Box::new(move |l| {
        println!("{l}");
        sink.borrow_mut().push(l.to_string());
    });
    runtime.setup(&mut model);
    runtime.started = true;
    let state = Rc::new(RefCell::new((model, runtime)));
    let (s1, s2) = (state.clone(), state.clone());
    let natives = Natives {
        send: Box::new(move |line| {
            let mut s = s1.borrow_mut();
            let (m, r) = &mut *s;
            r.on_line(m, &String::from_utf8_lossy(line));
        }),
        call: Box::new(move |line| {
            let mut s = s2.borrow_mut();
            let (m, r) = &mut *s;
            r.clock = now();
            r.on_line(m, &String::from_utf8_lossy(line)).unwrap_or_default()
        }),
    };
    let vm = Vm::new(&rbx_scripts::vm::prelude().unwrap(), natives).unwrap_or_else(|e| {
        eprintln!("{e}");
        std::process::exit(1)
    });
    {
        let mut s = state.borrow_mut();
        let (m, r) = &mut *s;
        let ws = m.service("Workspace");
        r.add_server_script(m, "Script", &source, ws);
    }
    let start = std::time::Instant::now();
    loop {
        loop {
            let line = state.borrow_mut().1.out.pop_front();
            let Some(line) = line else { break };
            if let Err(e) = vm.dispatch(&line) {
                println!("[luau] host error: {e}");
            }
        }
        {
            let mut s = state.borrow_mut();
            let (m, r) = &mut *s;
            r.clock = now();
            for t in r.due_timers() {
                r.fire_timer(m, t);
            }
        }
        if let Err(e) = vm.step() {
            println!("[luau] host error: {e}");
        }
        let done = lines.borrow().iter().any(|l| l.contains("error") || until.as_deref().is_some_and(|u| l.contains(u)));
        if done || start.elapsed().as_secs_f64() > seconds {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(16));
    }
    state.borrow_mut().1.save_datastores();
}
