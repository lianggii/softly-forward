# Flow

Flow adalah aplikasi produktivitas personal offline-first untuk mengatur rutinitas, pekerjaan, waktu, agenda, dan refleksi harian. Data disimpan secara lokal di perangkat. Flow tidak memerlukan akun, server, analytics, atau sinkronisasi cloud.

> **Status:** rilis awal `0.1.0` untuk Linux Fedora x86_64. Flow masih dalam pengembangan; simpan backup berkala dan kirim masukan lewat Issues.

## Unduh dan pasang di Fedora

1. Buka bagian **Releases** di halaman repository ini.
2. Unduh file `.rpm` dan `SHA256SUMS` dari versi terbaru.
3. Buka Terminal di folder unduhan, verifikasi paket, lalu jalankan:

   ```sh
   sha256sum -c SHA256SUMS
   sudo dnf install ./Flow-0.1.0-1.x86_64.rpm
   ```

   Jika nama file berbeda karena versinya lebih baru, gunakan nama file yang diunduh.
4. Buka **Flow** dari menu aplikasi KDE. Data Flow tersimpan di profil aplikasi pada perangkat ini.

Hapus aplikasi melalui **Software** atau jalankan `sudo dnf remove flow`. Menghapus aplikasi tidak menghapus data pribadi Flow; data tetap berada di profil pengguna.

Paket ini dibuat untuk Fedora Linux x86_64 dan memerlukan GTK 3, WebKitGTK 4.1, serta libappindicator. DNF akan memasang dependensi paket yang tersedia dari repositori Fedora.

## Apa yang bisa dilakukan

- **Today:** melihat rutinitas, pekerjaan terjadwal, dan acara untuk tanggal yang dipilih. Hari yang sudah di-finish menampilkan ringkasan yang ringkas.
- **Life Areas dan Routines:** mengelompokkan aktivitas berdasarkan bidang kehidupan; atur rutinitas per hari, tanggal tertentu, atau pola rotasi. Catatan pelaksanaan tetap terikat pada tanggalnya.
- **Tasks dan Projects:** mengelola pekerjaan yang menghasilkan sesuatu, terpisah dari rutinitas; jadwalkan pekerjaan dan catat waktu dengan timer atau entri manual.
- **Habits:** melacak perilaku secara mandiri, dengan hitungan, waktu, atau keduanya.
- **Calendar:** mencatat acara, agenda, dan outing. Kalender ini tidak dipakai untuk membuat rutinitas berulang.
- **Finish Day, Journal, dan Archive:** menyimpan refleksi, mood, rutinitas yang tidak terlaksana beserta alasannya, dan riwayat hari sebelumnya.
- **Backups:** ekspor dan pulihkan data dalam JSON.
- **Dark mode** dan pengingat desktop yang dapat diaktifkan dari pengaturan.

## Data dan backup

Semua data Flow disimpan di perangkat. Build desktop mempunyai profil penyimpanan sendiri, terpisah dari Flow yang dibuka di browser. Untuk memindahkan data, ekspor backup JSON dari aplikasi sumber lalu pulihkan melalui menu **Backups** di aplikasi tujuan. Pemulihan mengganti data aplikasi tujuan setelah konfirmasi. Jangan bagikan file backup karena isinya dapat mencakup data pribadi.

Rutinitas, kebiasaan, acara, task, waktu, dan jurnal tidak dihapus otomatis. Hari baru tidak menghapus riwayat sebelumnya. Instalasi baru dimulai kosong; buat Life Area dan rutinitas sesuai kebutuhanmu.

## Pengembangan di Fedora

Kebutuhan: Node.js 22.12+, pnpm 11, Rust stable, dan dependensi Tauri untuk Fedora.

```sh
sudo dnf install webkit2gtk4.1-devel openssl-devel curl wget file \
  libappindicator-gtk3-devel librsvg2-devel libxdo-devel \
  gcc gcc-c++ make rpm-build
```

Kemudian dari folder repository:

```sh
pnpm install
pnpm desktop:dev       # jalankan app desktop
pnpm test              # unit dan integrasi
pnpm test:e2e          # workflow browser
pnpm build             # build web/PWA
pnpm desktop:build:rpm # buat paket RPM Fedora
```

File RPM lokal dibuat di `src-tauri/target/release/bundle/rpm/`. Rilis bertag `vX.Y.Z` menjalankan validasi dan menerbitkan RPM beserta checksum SHA-256 sebagai GitHub Release.

## Batasan yang diketahui

- Pengingat desktop hanya berjalan saat Flow masih aktif. Pengingat tidak berjalan setelah memilih **Quit Flow** atau saat komputer mati; mulai otomatis saat login belum tersedia.
- Timer aktif disimpan berkala. Jika aplikasi atau komputer berhenti mendadak, pemulihan waktu akurat sampai heartbeat terakhir yang tersimpan.
- Data bersifat lokal per profil aplikasi dan tidak disinkronkan antarperangkat.
- Build yang tersedia saat ini hanya Fedora Linux x86_64. Windows dan Android belum didistribusikan.
- Pelacakan kompetensi dengan bukti, weekly review terstruktur, checklist task, prioritas, dan deadline belum tersedia.

## Versi dan masukan

Setiap versi yang dipublikasikan memiliki tag Git dan GitHub Release berisi paket instalasi serta checksum. Untuk membuat versi baru, samakan nomor versi di `package.json`, `src-tauri/tauri.conf.json`, dan `src-tauri/Cargo.toml`, perbarui `CHANGELOG.md`, lalu buat dan kirim tag `vX.Y.Z`. GitHub Actions akan menguji workflow, membuat RPM, dan menyimpan paket itu pada release versi tersebut.

Gunakan tab **Issues** di repository ini untuk melaporkan bug atau memberi saran. Sertakan versi Flow dan langkah untuk mengulang masalah; jangan lampirkan backup pribadi.
