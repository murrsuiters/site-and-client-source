//! Bytes kept on disk instead of in memory (as the Node.js server's
//! `gameserver/spill.mjs`): a temporary file of the
//! process, removed when it is closed (Linux: at once, kept while open;
//! Windows: when the last handle closes). Written once while a place is
//! read, then read back where needed; the system's file cache keeps what is
//! in use at hand without counting it as the process's memory.

use std::fs::{File, OpenOptions};
use std::io;
use std::sync::atomic::{AtomicU32, Ordering};

/// The spill file (see the module docs).
pub struct Spill {
    file: File,
    size: u64,
}

static NEXT: AtomicU32 = AtomicU32::new(0);

impl Spill {
    /// A new, empty spill file in the system's temporary folder.
    pub fn create() -> io::Result<Spill> {
        let name = format!("rbx-place-{}-{}.bin", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
        let path = std::env::temp_dir().join(name);
        let mut options = OpenOptions::new();
        options.read(true).write(true).create_new(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            const FILE_FLAG_DELETE_ON_CLOSE: u32 = 0x0400_0000;
            const FILE_ATTRIBUTE_TEMPORARY: u32 = 0x100;
            const GENERIC_READ: u32 = 0x8000_0000;
            const GENERIC_WRITE: u32 = 0x4000_0000;
            const DELETE: u32 = 0x0001_0000;
            options
                .access_mode(GENERIC_READ | GENERIC_WRITE | DELETE)
                .custom_flags(FILE_FLAG_DELETE_ON_CLOSE)
                .attributes(FILE_ATTRIBUTE_TEMPORARY);
        }
        let file = options.open(&path)?;
        #[cfg(not(windows))]
        {
            let _ = std::fs::remove_file(&path);
        }
        Ok(Spill { file, size: 0 })
    }

    /// Appends bytes; their offset in the file. (Written at an offset:
    /// reading moves a Windows file's position.)
    pub fn write(&mut self, bytes: &[u8]) -> io::Result<u64> {
        let at = self.size;
        #[cfg(unix)]
        {
            use std::os::unix::fs::FileExt;
            self.file.write_all_at(bytes, at)?;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::FileExt;
            let mut done = 0;
            while done < bytes.len() {
                let n = self.file.seek_write(&bytes[done..], at + done as u64)?;
                if n == 0 {
                    return Err(io::Error::new(io::ErrorKind::WriteZero, "spill file write"));
                }
                done += n;
            }
        }
        self.size += bytes.len() as u64;
        Ok(at)
    }

    /// Reads bytes written at `at`.
    pub fn read(&self, at: u64, out: &mut [u8]) -> io::Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::FileExt;
            self.file.read_exact_at(out, at)
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::FileExt;
            let mut done = 0;
            while done < out.len() {
                let n = self.file.seek_read(&mut out[done..], at + done as u64)?;
                if n == 0 {
                    return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "spill file ends early"));
                }
                done += n;
            }
            Ok(())
        }
    }

    /// Bytes written.
    pub fn size(&self) -> u64 {
        self.size
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn write_and_read_back() {
        let mut s = super::Spill::create().unwrap();
        let a = s.write(b"hello").unwrap();
        let b = s.write(b"world!").unwrap();
        let mut out = [0u8; 6];
        s.read(b, &mut out).unwrap();
        assert_eq!(&out, b"world!");
        let mut out = [0u8; 5];
        s.read(a, &mut out).unwrap();
        assert_eq!(&out, b"hello");
        assert_eq!(s.size(), 11);
        // A write after a read still appends.
        let c = s.write(b"!!").unwrap();
        assert_eq!(c, 11);
        let mut out = [0u8; 13];
        s.read(0, &mut out).unwrap();
        assert_eq!(&out, b"helloworld!!!");
    }
}
