use rand::RngCore;
use serde::Deserialize;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::State;

const SESSION_LIFETIME: Duration = Duration::from_secs(300);
const MAX_REQUEST_BODY: usize = 16_384;

#[derive(Clone, Default)]
pub struct DesktopGoogleAuthState(Arc<Mutex<Option<PendingSession>>>);

struct PendingSession {
    id: String,
    id_token: Option<String>,
    expires_at: Instant,
    expired: bool,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FirebaseWebConfig {
    api_key: String,
    auth_domain: String,
    project_id: String,
    app_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuthCompletion {
    session_id: String,
    id_token: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalAuthPoll {
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    id_token: Option<String>,
}

#[tauri::command]
pub fn start_external_google_auth(
    state: State<'_, DesktopGoogleAuthState>,
    config: FirebaseWebConfig,
) -> Result<String, String> {
    if [
        config.api_key.as_str(),
        config.auth_domain.as_str(),
        config.project_id.as_str(),
        config.app_id.as_str(),
    ]
    .iter()
    .any(|value| value.is_empty() || value.len() > 1024)
    {
        return Err("Firebase sign-in settings are incomplete.".into());
    }

    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|error| error.to_string())?;
    listener
        .set_nonblocking(true)
        .map_err(|error| error.to_string())?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let session_id = random_session_id();
    let expires_at = Instant::now() + SESSION_LIFETIME;
    let page = build_sign_in_page(&config, &session_id)?;

    {
        let mut active = state
            .0
            .lock()
            .map_err(|_| "Google sign-in could not start.")?;
        if active
            .as_ref()
            .is_some_and(|session| !session.expired && session.expires_at > Instant::now())
        {
            return Err("A Google sign-in is already open. Finish it in the browser first.".into());
        }
        *active = Some(PendingSession {
            id: session_id.clone(),
            id_token: None,
            expires_at,
            expired: false,
        });
    }

    let shared_state = state.0.clone();
    let worker_session_id = session_id.clone();
    thread::spawn(move || {
        while Instant::now() < expires_at {
            let should_stop = shared_state
                .lock()
                .map(|active| {
                    active.as_ref().is_none_or(|session| {
                        session.id != worker_session_id || session.id_token.is_some()
                    })
                })
                .unwrap_or(true);
            if should_stop {
                return;
            }

            match listener.accept() {
                Ok((stream, _)) => {
                    let _ = serve_auth_request(stream, &worker_session_id, &page, &shared_state);
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(100));
                }
                Err(_) => break,
            }
        }

        if let Ok(mut active) = shared_state.lock() {
            if let Some(session) = active
                .as_mut()
                .filter(|session| session.id == worker_session_id)
            {
                session.expired = true;
            }
        }
    });

    let url = format!("http://127.0.0.1:{port}/");
    if let Err(error) = open_system_browser(&url) {
        if let Ok(mut active) = state.0.lock() {
            if active
                .as_ref()
                .is_some_and(|session| session.id == session_id)
            {
                *active = None;
            }
        }
        return Err(error);
    }

    Ok(session_id)
}

#[tauri::command]
pub fn poll_external_google_auth(
    state: State<'_, DesktopGoogleAuthState>,
    session_id: String,
) -> Result<ExternalAuthPoll, String> {
    let mut active = state
        .0
        .lock()
        .map_err(|_| "Google sign-in status is unavailable.")?;
    let Some(session) = active.as_mut().filter(|session| session.id == session_id) else {
        return Err("Google sign-in expired. Start again when you are ready.".into());
    };

    if let Some(id_token) = session.id_token.take() {
        *active = None;
        return Ok(ExternalAuthPoll {
            status: "complete",
            id_token: Some(id_token),
        });
    }

    if session.expired || session.expires_at <= Instant::now() {
        *active = None;
        return Ok(ExternalAuthPoll {
            status: "expired",
            id_token: None,
        });
    }

    Ok(ExternalAuthPoll {
        status: "pending",
        id_token: None,
    })
}

fn random_session_id() -> String {
    let mut bytes = [0_u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    let mut encoded = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(encoded, "{byte:02x}");
    }
    encoded
}

fn build_sign_in_page(config: &FirebaseWebConfig, session_id: &str) -> Result<String, String> {
    let config_json = serde_json::to_string(config)
        .map_err(|error| format!("Could not prepare Google sign-in: {error}"))?
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026");
    let session_json = serde_json::to_string(session_id)
        .map_err(|error| format!("Could not prepare Google sign-in: {error}"))?;

    Ok(format!(
        r##"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>Sign in to Softly Forward</title>
  <style>
    :root {{ color-scheme: light dark; font: 16px system-ui, sans-serif; }}
    body {{ min-height: 100vh; margin: 0; display: grid; place-items: center; background: #101a16; color: #f1f4ef; }}
    main {{ width: min(26rem, calc(100vw - 3rem)); padding: 2rem; border: 1px solid #30443a; border-radius: 1rem; background: #19251f; box-sizing: border-box; }}
    h1 {{ margin: 0 0 .5rem; font-size: 1.25rem; }}
    p {{ color: #b8c9be; line-height: 1.55; }}
    button {{ min-height: 2.8rem; border: 0; border-radius: .65rem; padding: 0 1rem; background: #86c7a1; color: #102018; font: inherit; font-weight: 650; cursor: pointer; }}
    button:disabled {{ opacity: .65; cursor: progress; }}
    #status {{ min-height: 1.5rem; margin-bottom: 0; }}
  </style>
</head>
<body>
  <main>
    <h1>Connect Softly Forward</h1>
    <p>Sign in securely in your browser. Your workspace remains stored on this device and syncs only after you connect.</p>
    <button id="sign-in" type="button">Continue with Google</button>
    <p id="status" role="status" aria-live="polite"></p>
  </main>
  <script type="module">
    import {{ initializeApp }} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-app.js";
    import {{ getAuth, GoogleAuthProvider, inMemoryPersistence, setPersistence, signInWithPopup }} from "https://www.gstatic.com/firebasejs/13.1.0/firebase-auth.js";

    const firebaseConfig = {config_json};
    const sessionId = {session_json};
    const button = document.querySelector("#sign-in");
    const status = document.querySelector("#status");

    button.addEventListener("click", async () => {{
      button.disabled = true;
      status.textContent = "Opening Google sign-in…";
      try {{
        const auth = getAuth(initializeApp(firebaseConfig));
        await setPersistence(auth, inMemoryPersistence);
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({{ prompt: "select_account" }});
        const result = await signInWithPopup(auth, provider);
        const idToken = await result.user.getIdToken();
        const response = await fetch("/complete", {{
          method: "POST",
          headers: {{ "Content-Type": "application/json" }},
          body: JSON.stringify({{ sessionId, idToken }})
        }});
        if (!response.ok) throw new Error("Softly Forward did not receive the sign-in confirmation.");
        status.textContent = "Connected. You can return to Softly Forward.";
      }} catch (error) {{
        status.textContent = error instanceof Error ? error.message : "Google sign-in could not finish.";
        button.disabled = false;
      }}
    }});
  </script>
</body>
</html>"##
    ))
}

fn serve_auth_request(
    mut stream: TcpStream,
    session_id: &str,
    page: &str,
    state: &Arc<Mutex<Option<PendingSession>>>,
) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(8)))?;
    stream.set_write_timeout(Some(Duration::from_secs(8)))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line)? == 0 {
        return Ok(());
    }
    let mut content_length = 0_usize;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                content_length = value.trim().parse().unwrap_or(0);
            }
        }
    }
    if content_length > MAX_REQUEST_BODY {
        return write_response(
            &mut stream,
            "413 Payload Too Large",
            "text/plain",
            b"Request too large",
        );
    }
    let mut body = vec![0_u8; content_length];
    reader.read_exact(&mut body)?;
    drop(reader);

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let path = parts
        .next()
        .unwrap_or_default()
        .split('?')
        .next()
        .unwrap_or_default();
    if method == "GET" && path == "/" {
        return write_response(
            &mut stream,
            "200 OK",
            "text/html; charset=utf-8",
            page.as_bytes(),
        );
    }
    if method == "POST" && path == "/complete" {
        let completion = serde_json::from_slice::<AuthCompletion>(&body);
        let Ok(completion) = completion else {
            return write_response(
                &mut stream,
                "400 Bad Request",
                "text/plain",
                b"Invalid sign-in response",
            );
        };
        if completion.session_id != session_id
            || completion.id_token.is_empty()
            || completion.id_token.len() > 8192
        {
            return write_response(
                &mut stream,
                "400 Bad Request",
                "text/plain",
                b"Invalid sign-in response",
            );
        }
        let mut active = match state.lock() {
            Ok(active) => active,
            Err(_) => {
                return write_response(
                    &mut stream,
                    "500 Internal Server Error",
                    "text/plain",
                    b"Sign-in state unavailable",
                )
            }
        };
        let Some(session) = active
            .as_mut()
            .filter(|session| session.id == session_id && !session.expired)
        else {
            return write_response(
                &mut stream,
                "410 Gone",
                "text/plain",
                b"Sign-in session expired",
            );
        };
        session.id_token = Some(completion.id_token);
        return write_response(
            &mut stream,
            "200 OK",
            "text/plain; charset=utf-8",
            b"Sign-in complete. Return to Softly Forward.",
        );
    }

    write_response(&mut stream, "404 Not Found", "text/plain", b"Not found")
}

fn write_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
) -> std::io::Result<()> {
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\nCross-Origin-Opener-Policy: same-origin-allow-popups\r\n\r\n",
        body.len()
    )?;
    stream.write_all(body)
}

fn open_system_browser(url: &str) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    let mut command = Command::new("xdg-open");
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = Command::new("rundll32.exe");
        command.arg("url.dll,FileProtocolHandler");
        command
    };
    #[cfg(target_os = "macos")]
    let mut command = Command::new("open");
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    return Err("System-browser Google sign-in is not supported on this desktop platform.".into());

    command
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Could not open your system browser: {error}"))
}
