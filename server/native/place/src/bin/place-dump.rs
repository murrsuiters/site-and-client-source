//! place-dump: a place file read by rbx-place, as the canonical text dump
//! (`rbx_place::dump`) that `tools/rust/place-dump.mjs` prints for the
//! Node.js reader (tools/rust/compare-place.mjs compares the two).
//!
//!   place-dump <file>             the dump, on stdout
//!   place-dump <file> --measure   time, peak and current memory (Linux), storage (JSON)
//!   place-dump <file> --stats     the largest columns and strings
//!   --no-compress, --no-spill     storage options (ReadOptions)
//!
//! RBX_PLACE_TRACE=1 prints memory at points of reading (Linux).

use std::io::{BufWriter, Write};
use std::time::Instant;

fn status_kb(key: &str) -> Option<u64> {
    let text = std::fs::read_to_string("/proc/self/status").ok()?;
    let line = text.lines().find(|l| l.starts_with(key))?;
    line.split_whitespace().nth(1)?.parse().ok()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(file) = args.iter().find(|a| !a.starts_with("--")) else {
        eprintln!("usage: place-dump <file> [--measure | --stats] [--no-compress] [--no-spill]");
        std::process::exit(2);
    };
    let options = rbx_place::ReadOptions {
        compress_strings: !args.iter().any(|a| a == "--no-compress"),
        spill: !args.iter().any(|a| a == "--no-spill"),
        ..Default::default()
    };
    let started = Instant::now();
    let place = match rbx_place::read_file(file, &options) {
        Ok(place) => place,
        Err(e) => {
            eprintln!("place-dump: {file}: {e}");
            std::process::exit(1);
        }
    };
    let seconds = started.elapsed().as_secs_f64();
    let mb = |b: usize| (b as f64 / 1048576.0 * 10.0).round() / 10.0;
    if args.iter().any(|a| a == "--measure") {
        let m = place.memory();
        let kb = |k: Option<u64>| k.map(|k| ((k as f64 / 1024.0) * 10.0).round() / 10.0).unwrap_or(-1.0);
        println!(
            "{{\"file\":{:?},\"reader\":\"rust\",\"seconds\":{:.2},\"peakMb\":{},\"rssAfterMb\":{},\"instances\":{},\"storageMb\":{},\"stringsMb\":{},\"stringsRawMb\":{},\"strings\":{},\"columnsMb\":{},\"instancesMb\":{},\"spilledMb\":{}}}",
            file,
            seconds,
            kb(status_kb("VmHWM:")),
            kb(status_kb("VmRSS:")),
            place.len(),
            mb(m.total),
            mb(m.strings),
            mb(m.strings_raw),
            place.strings().count(),
            mb(m.columns),
            mb(m.instances),
            mb(m.spilled)
        );
        return;
    }
    if args.iter().any(|a| a == "--stats") {
        let mut columns: Vec<(usize, String)> = Vec::new();
        for class in place.classes() {
            for c in class.columns() {
                columns.push((c.memory(), format!("{}.{} {:?}, {} rows, {} bytes on disk", class.name(), c.name(), c.node_type(), class.len(), c.spilled())));
            }
        }
        columns.sort_by_key(|c| std::cmp::Reverse(c.0));
        for (bytes, name) in columns.iter().take(40) {
            println!("{bytes:>10}  {name}");
        }
        let strings = place.strings();
        let mut lengths: Vec<usize> = (0..strings.count() as u32).map(|i| strings.len_of(rbx_place::StrId::from_index(i))).collect();
        lengths.sort_by_key(|&n| std::cmp::Reverse(n));
        println!("strings: {} different, {} MB; largest {:?}", lengths.len(), mb(lengths.iter().sum()), &lengths[..lengths.len().min(10)]);
        println!("{:?}", place.memory());
        return;
    }
    let stdout = std::io::stdout();
    let mut out = BufWriter::with_capacity(1 << 20, stdout.lock());
    if let Err(e) = rbx_place::dump::dump(&place, &mut out).and_then(|_| out.flush()) {
        if e.kind() != std::io::ErrorKind::BrokenPipe {
            eprintln!("place-dump: {e}");
            std::process::exit(1);
        }
    }
}
