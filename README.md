# Softly Forward

Softly Forward adalah ruang kerja personal untuk menyusun hari dengan lebih ringan: rutinitas, task, agenda, habits, notes, dan journal berada dalam satu aplikasi. Aplikasi ini local-first dan offline-capable. Data tetap berada di perangkat; tidak ada akun, server aplikasi, analytics, atau sinkronisasi cloud.

> **Status rilis:** versi publik terakhir di GitHub adalah `0.1.0` untuk Fedora Linux x86_64. Versi source ini `1.1.0`; versi ini disiapkan di branch `main` dan belum diberi tag atau dipublikasikan sebagai release.

## Instalasi Fedora

1. Buka halaman **Releases** repository ini.
2. Unduh paket `.rpm` dan `SHA256SUMS` dari rilis yang diinginkan.
3. Dari folder unduhan, verifikasi lalu pasang paket:

   ```sh
   sha256sum -c SHA256SUMS
   sudo dnf install ./*.rpm
   ```

4. Buka **Softly Forward** dari menu aplikasi.

Paket Fedora x86_64 memerlukan GTK 3, WebKitGTK 4.1, dan libappindicator. DNF memasang dependensi yang tersedia dari repositori Fedora.

### Beralih dari Flow

Tutup aplikasi Flow yang lama sebelum membuka Softly Forward. Penyimpanan lokal lama tetap dipakai agar task, rutinitas, journal, dan preferensi tidak hilang. Setelah Softly Forward berhasil dibuka, paket lama dapat dihapus dengan:

```sh
sudo dnf remove flow
```

Penghapusan paket tidak menghapus data personal. Database serta folder profil desktop mempertahankan jalur internal lama agar data tetap terbaca. Preferensi lama disalin ke nama kunci Softly Forward saat aplikasi pertama kali dibuka; data lama tidak dihapus. Softly Forward juga tetap menerima file backup dan tautan notes yang dibuat aplikasi lama.

## Fitur

- **Today:** melihat rutinitas, task terjadwal, dan acara pada tanggal pilihan. Hari yang sudah diselesaikan menampilkan ringkasan.
- **Routines dan Life Areas:** mengatur rutinitas per hari, tanggal, atau pola rotasi. Blok waktu bisa disesuaikan; adaptasi hanya mengatur ulang rutinitas tersisa dalam blok aktif, dengan mempertimbangkan acara kalender.
- **Tasks dan Projects:** menangkap task di Inbox, mengelompokkan pekerjaan dalam project dan Life Areas, lalu mengelola goal, milestone, checklist, estimasi usaha, jadwal berulang, dan waktu yang dicatat.
- **Habits:** mencatat jumlah, durasi, atau keduanya. Catatan lama tetap tersimpan meski rutinitas atau habit diubah.
- **Calendar:** mengelola agenda, janji, dan outing.
- **Notes:** membuat notebook dan notes, menyematkan, memberi tag, mencari, serta memformat isi dengan Markdown.
- **Journal dan Finish Day:** menulis refleksi harian, mencatat mood, meninjau aktivitas yang selesai atau terlewat, dan membuka kembali riwayat hari sebelumnya.
- **Settings:** memilih tema system, light, dark, atau Dracula; memilih palette; mengatur pengingat serta waktu Finish Day.
- **Recovery dan backup:** memulihkan task yang diarsipkan atau dihapus, melihat versi task sebelumnya, dan mengekspor atau memulihkan seluruh data melalui file JSON.
- **Sidebar dan pencarian:** mengubah lebar sidebar, menyembunyikannya, dan mencari task, project, Life Area, serta isi notes.

## Data, privasi, sync, dan backup

Softly Forward tetap local-first: data workspace disimpan di IndexedDB dan perubahan tetap bisa dibuat saat offline. Sync Google bersifat opsional. Setelah Firebase dikonfigurasi dan kamu masuk dengan akun Google yang sama, perubahan workspace akan disinkronkan saat perangkat online. Data workspace di cloud dibatasi ke akun yang sedang masuk melalui Firestore Security Rules; preferensi perangkat, izin notifikasi, dan suara tetap lokal. Backup JSON tetap tersedia dan tidak diunggah otomatis.

Saat pindah dari preview browser ke aplikasi Linux atau Android, IndexedDB masing-masing aplikasi terpisah. Ekspor backup JSON dari preview yang menyimpan data kamu, pulihkan backup itu di aplikasi Linux sebelum masuk dan sync pertama, lalu login di Android dengan akun Google yang sama.

Jika note yang sama diedit di dua perangkat saat keduanya offline, kedua isi dipertahankan: versi cloud tetap di note utama dan versi lokal disimpan sebagai “conflict copy”. Perubahan pada record lain disatukan berdasarkan waktu pembaruan. Menghapus data lokal yang sebelumnya sudah disinkronkan akan mengirim tombstone agar penghapusan ikut tersinkron.

### Menyiapkan Firebase Spark

1. Buat project Firebase pada paket Spark, aktifkan **Authentication → Google**, lalu buat database **Cloud Firestore**.
2. Daftarkan aplikasi web di project tersebut dan salin konfigurasi web Firebase.
3. Salin `.env.example` menjadi `.env.local`, lalu isi `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, dan `VITE_FIREBASE_APP_ID` dari konfigurasi tadi. Untuk login Android native, tambahkan `VITE_FIREBASE_WEB_CLIENT_ID` dari konfigurasi Authentication → Google. File `.env.local` diabaikan Git dan nilainya dibundel saat build.
4. Pasang isi `firestore.rules` lewat tab **Rules** di Firebase Console, lalu terbitkan. Aturan membatasi data ke path milik UID akun yang masuk dan menolak penghapusan dokumen cloud secara fisik.
5. Jalankan ulang atau build aplikasi. Pada perangkat pertama, masuk dari Settings untuk menggabungkan workspace lokal ke cloud; perangkat berikutnya mengunduh workspace akun yang sama.

Untuk menggunakan Firebase CLI, pilih project yang sama lalu jalankan `firebase deploy --only firestore:rules`. Jangan pernah menaruh service account key di aplikasi. Kunci konfigurasi web Firebase memang dipakai client; perlindungan akses data dilakukan oleh Security Rules.

Google OAuth harus diaktifkan di Authentication. Preview browser memakai Firebase Auth popup. Aplikasi Android memakai Credential Manager dan mengirim Google ID token ke Firebase Auth. Aplikasi desktop Tauri membuka browser sistem untuk login lalu mengembalikan token sekali pakai melalui koneksi loopback lokal; halaman login tidak dibuka di WebView tertanam.

Sebelum login Android dapat diuji, daftarkan Android app di Firebase dengan package ID `app.softlyforward.productivity` dan tambahkan SHA-1 sertifikat debug `C9:21:12:3E:79:44:C1:0A:23:B0:EC:CB:AA:E6:85:43:F0:CD:20:16` pada **Project settings → Your apps**. Fingerprint debug dapat dilihat dengan `keytool -list -v -keystore "$HOME/.android/debug.keystore" -alias androiddebugkey -storepass android`. Untuk build APK lokal di Linux, jalankan `source scripts/android-env.sh`, lalu `pnpm android:build:apk`. Build release yang didistribusikan memerlukan sertifikat release sendiri dan SHA-1 release itu juga harus ditambahkan di Firebase.

Tanpa konfigurasi Firebase, data tetap hanya berada di perangkat. Untuk memindahkan data sekarang, ekspor backup JSON dari perangkat sumber lalu pulihkan di perangkat tujuan. Pemulihan menggantikan data di perangkat tujuan setelah konfirmasi. File backup dapat berisi data pribadi, jadi simpan dengan aman.

Softly Forward menerima backup lama yang dibuat sebelum pergantian nama. Database lokal dan lokasi profil desktop mempertahankan namespace sebelumnya; preferensi dipindahkan dengan menyalin nilainya ke kunci baru tanpa menghapus kunci lama. Menginstal aplikasi di perangkat baru tetap memulai dengan data kosong sampai backup dipulihkan.

## Menjalankan dari source

Di Fedora, siapkan Node.js 22.12+, pnpm 11, Rust stable, serta dependensi Tauri:

```sh
sudo dnf install webkit2gtk4.1-devel openssl-devel curl wget file \
  libappindicator-gtk3-devel librsvg2-devel libxdo-devel \
  gcc gcc-c++ make rpm-build
```

Dari folder repository:

```sh
pnpm install
pnpm desktop:dev       # jalankan aplikasi desktop
pnpm build             # build UI web dan PWA
pnpm test              # unit dan integrasi
pnpm test:e2e          # workflow browser
pnpm desktop:build:rpm # buat paket Fedora
```

Paket lokal dibuat di `src-tauri/target/release/bundle/rpm/`. Rilis dibuat dengan tag `vX.Y.Z` yang sama dengan versi di `package.json`, `src-tauri/tauri.conf.json`, dan `src-tauri/Cargo.toml`. GitHub Actions menjalankan pemeriksaan, membuat RPM, lalu mengunggah checksum SHA-256.

### Windows dan Android

UI dan data layer yang sama digunakan lintas target. System tray dan minimize-on-close hanya tersedia di desktop.

- **Windows:** jalankan `pnpm desktop:build:windows` di Windows dengan Rust stable, Node.js/pnpm, Visual Studio C++ Build Tools, dan WebView2. Tauri membuat installer MSI dan NSIS.
- **Android:** siapkan Android Studio, Android SDK/NDK, Java 17+, Rust stable, dan Android Rust target. Inisialisasi sekali dengan `pnpm android:init -- --ci`, lalu buat APK dengan `pnpm android:build:apk` atau AAB dengan `pnpm android:build:aab`.

Build Windows dan Android belum tercatat sebagai rilis publik dan perlu divalidasi pada perangkat target.

## Batasan saat ini

- Sinkronisasi lintas perangkat tersedia setelah Firebase Spark disiapkan dan kamu masuk dengan akun Google yang sama pada setiap perangkat.
- Pengingat desktop berjalan selama aplikasi terbuka. Pengingat tidak berjalan setelah aplikasi ditutup atau komputer mati.
- Sistem operasi mobile dapat menangguhkan aplikasi di latar belakang; pengingat Android native belum tersedia.
- Timer aktif dipulihkan sampai heartbeat terakhir yang tersimpan jika aplikasi berhenti mendadak.
- Weekly Review terstruktur dan pelacakan skill/competency dengan bukti belum tersedia.

## Versi dan masukan

Setiap rilis publik menggunakan tag Git dan GitHub Release berisi paket instalasi serta checksum. Sebelum membuat tag, samakan nomor versi di `package.json`, `src-tauri/tauri.conf.json`, dan `src-tauri/Cargo.toml`, lalu perbarui `CHANGELOG.md`.

Laporkan bug atau saran melalui **Issues**. Sertakan versi Softly Forward dan langkah untuk mengulang bug; jangan lampirkan file backup pribadi.
