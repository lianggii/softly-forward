#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    softly_forward_lib::run();
}
