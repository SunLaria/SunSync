#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::process::Command;

fn find_main_executable() -> Option<PathBuf> {
    let helper_exe = std::env::current_exe().ok()?;
    let helper_dir = helper_exe.parent()?;

    let candidate_names = [
        "SunSync.exe",
        "study-lens-ai.exe",
    ];

    for name in &candidate_names {
        let p = helper_dir.join(name);
        if p.exists() {
            return Some(p);
        }
    }

    if let Some(parent) = helper_dir.parent() {
        for name in &candidate_names {
            let p = parent.join(name);
            if p.exists() {
                return Some(p);
            }
        }
    }

    None
}

fn main() {
    if let Some(main_exe) = find_main_executable() {
        let mut cmd = Command::new(&main_exe);
        cmd.arg("--capture");
        if let Some(dir) = main_exe.parent() {
            cmd.current_dir(dir);
        }
        let _ = cmd.spawn();
    }
}
