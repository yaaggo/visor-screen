// visor-service: responde a avisos de administrador (UAC) e a tela de bloqueio pelo celular. Ver docs/controle-remoto.md.
//
// Roda como SYSTEM, entao a regra e: nada do que o usuario executa pode comanda-lo. Os comandos vem cifrados do celular
// (secure.rs) e so de aparelhos autorizados num aviso de administrador, com o mesmo codigo nas duas telas. O Visor so
// carrega os bytes pelo pipe. Programa e chaves ficam em Arquivos de Programas, onde so administradores gravam.
//
//   service                         o servico do Windows
//   agent                           o processo na sessao do usuario (agent.rs)
//   elevate install CHAVE NOME      pede permissao de administrador e instala, autorizando o aparelho
//   elevate uninstall               pede permissao e remove tudo
//   install CHAVE NOME SID / uninstall   o que roda depois da permissao
// Pipe \\.\pipe\visor-control, mensagens = tamanho (u32) + bytes. A primeira escolhe:
//   'S' -> versao e aparelhos autorizados; 'F' + chave -> esquece o aparelho; 'H' + HELLO -> 'H' + resposta ou 'N'
// Depois do HELLO aceito, tudo e cifrado, nos dois sentidos.
#[path = "../agent.rs"]
mod agent;
#[path = "../input.rs"]
mod input;
#[path = "../secure.rs"]
mod secure;

use std::{
    ffi::OsString,
    fs::File,
    io::{Read, Write},
    mem::size_of,
    os::windows::{ffi::OsStringExt, io::FromRawHandle},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    thread,
    time::Duration,
};
use windows::{
    Win32::{
        Foundation::*,
        Security::{Authorization::*, *},
        Storage::FileSystem::*,
        System::{IO::*, Pipes::*, Services::*, Threading::*},
        UI::{Shell::*, WindowsAndMessaging::*},
    },
    core::{Error, HSTRING, PCWSTR, PWSTR, Result, w},
};

const VERSION: u32 = 1;
const PIPE: &str = r"\\.\pipe\visor-control";
const SERVICE: PCWSTR = w!("VisorControl");
const FOLDER: &str = "Visor Control";
const EXE: &str = "visor-service.exe";
const KEYS: &str = "keys.txt";
const MAX_PHONES: usize = 16;
const MAX_IN: usize = 8 * 1024;
const MAX_OUT: usize = 512 * 1024;
const CANCELLED: u32 = 1223;

fn fail(text: &str) -> Error {
    Error::new(E_FAIL, text)
}

// ---------- chaves: segredo do servico, dono do PC e aparelhos autorizados ----------

struct Keys {
    path: PathBuf,
    secret: p256::SecretKey,
    user: String,
    phones: Vec<(Vec<u8>, String)>,
}

impl Keys {
    fn load(path: &Path) -> Option<Keys> {
        let text = std::fs::read_to_string(path).ok()?;
        let (mut secret, mut user, mut phones) = (None, String::new(), Vec::new());
        for line in text.lines() {
            let mut p = line.splitn(3, ' ');
            match (p.next(), p.next(), p.next()) {
                (Some("secret"), Some(v), _) => secret = p256::SecretKey::from_slice(&secure::unhex(v)?).ok(),
                (Some("user"), Some(v), _) => user = v.into(),
                (Some("phone"), Some(v), name) => phones.push((secure::unhex(v)?, name.unwrap_or("").into())),
                _ => {}
            }
        }
        Some(Keys { path: path.into(), secret: secret?, user, phones })
    }

    /// Readable by SYSTEM and administrators only.
    fn save(&self) -> Result<()> {
        let mut text = format!("secret {}\nuser {}\n", secure::hex(&self.secret.to_bytes()), self.user);
        for (key, name) in &self.phones {
            text += &format!("phone {} {name}\n", secure::hex(key));
        }
        let fresh = self.path.with_extension("new");
        let _ = std::fs::remove_file(&fresh);
        let mut sddl = "D:P(A;;FA;;;SY)(A;;FA;;;BA)".to_string();
        if cfg!(debug_assertions) {
            sddl += &format!("(A;;FA;;;{})", self.user); // tests run without administrator rights
        }
        with_security(&sddl, |sa| unsafe {
            let handle = CreateFileW(&HSTRING::from(fresh.as_path()), GENERIC_WRITE.0, FILE_SHARE_NONE, Some(sa), CREATE_NEW, FILE_ATTRIBUTE_NORMAL, None)?;
            File::from_raw_handle(handle.0).write_all(text.as_bytes()).map_err(Error::from)
        })?;
        std::fs::rename(&fresh, &self.path).map_err(Error::from)
    }
}

fn with_security<T>(sddl: &str, run: impl FnOnce(*const SECURITY_ATTRIBUTES) -> Result<T>) -> Result<T> {
    unsafe {
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(&HSTRING::from(sddl), SDDL_REVISION_1, &mut descriptor, None)?;
        let sa = SECURITY_ATTRIBUTES { nLength: size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: descriptor.0, bInheritHandle: false.into() };
        let out = run(&sa);
        LocalFree(Some(HLOCAL(descriptor.0)));
        out
    }
}

/// Known folder, not the environment variable: the variables of an elevated program come from the user.
fn folder() -> Result<PathBuf> {
    unsafe {
        let raw = SHGetKnownFolderPath(&FOLDERID_ProgramFiles, KF_FLAG_DEFAULT, None)?;
        let path = PathBuf::from(OsString::from_wide(raw.as_wide()));
        windows::Win32::System::Com::CoTaskMemFree(Some(raw.0.cast()));
        Ok(path.join(FOLDER))
    }
}

// ---------- pipe ----------

/// Reads and writes at the same time from two threads: overlapped, each call with its own event.
struct Pipe(HANDLE);
unsafe impl Send for Pipe {}
unsafe impl Sync for Pipe {}

impl Pipe {
    fn wait(&self, start: impl FnOnce(*mut OVERLAPPED) -> Result<()>) -> Result<usize> {
        unsafe {
            let event = CreateEventW(None, true, false, None)?;
            let mut op = OVERLAPPED { hEvent: event, ..Default::default() };
            let mut moved = 0;
            let done = match start(&mut op) {
                Err(err) if err.code() == ERROR_PIPE_CONNECTED.to_hresult() => Ok(()),
                Err(err) if err.code() != ERROR_IO_PENDING.to_hresult() => Err(err),
                _ => GetOverlappedResult(self.0, &op, &mut moved, true),
            };
            let _ = CloseHandle(event);
            done.map(|_| moved as usize)
        }
    }
    fn read(&self, buf: &mut [u8]) -> Result<()> {
        let mut at = 0;
        while at < buf.len() {
            let n = self.wait(|op| unsafe { ReadFile(self.0, Some(&mut buf[at..]), None, Some(op)) })?;
            if n == 0 {
                return Err(ERROR_BROKEN_PIPE.into());
            }
            at += n;
        }
        Ok(())
    }
    fn message(&self) -> Result<Vec<u8>> {
        let mut len = [0u8; 4];
        self.read(&mut len)?;
        let len = u32::from_le_bytes(len) as usize;
        if len == 0 || len > MAX_IN {
            return Err(fail("tamanho"));
        }
        let mut data = vec![0u8; len];
        self.read(&mut data)?;
        Ok(data)
    }
    fn send(&self, data: &[u8]) -> Result<()> {
        let mut all = (data.len() as u32).to_le_bytes().to_vec();
        all.extend_from_slice(data);
        let mut at = 0;
        while at < all.len() {
            at += self.wait(|op| unsafe { WriteFile(self.0, Some(&all[at..]), None, Some(op)) })?;
        }
        Ok(())
    }
}
impl Drop for Pipe {
    fn drop(&mut self) {
        unsafe {
            let _ = DisconnectNamedPipe(self.0);
            let _ = CloseHandle(self.0);
        }
    }
}

/// Accepts connections forever. `launch` starts the agent in the session of whoever connected.
fn serve(pipe: &str, keys: PathBuf, launch: fn(u32) -> Result<Agent>) -> Result<()> {
    let user = Keys::load(&keys).ok_or_else(|| fail("chaves"))?.user;
    // SYSTEM and the owner of this PC, at normal integrity (browser sandboxes stay out); never over the network.
    let sddl = format!("D:P(A;;GA;;;SY)(A;;GRGW;;;{user})S:(ML;;NW;;;ME)");
    let mut first = FILE_FLAG_FIRST_PIPE_INSTANCE;
    loop {
        let handle = with_security(&sddl, |sa| unsafe {
            let h = CreateNamedPipeW(
                &HSTRING::from(pipe),
                PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | first,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                65536,
                65536,
                0,
                Some(sa),
            );
            if h.is_invalid() { Err(Error::from_thread()) } else { Ok(h) }
        })?;
        first = FILE_FLAGS_AND_ATTRIBUTES(0);
        let pipe = Pipe(handle);
        if pipe.wait(|op| unsafe { ConnectNamedPipe(pipe.0, Some(op)) }).is_err() {
            thread::sleep(Duration::from_millis(100));
            continue;
        }
        let keys = keys.clone();
        thread::spawn(move || {
            let _ = client(Arc::new(pipe), &keys, launch);
        });
    }
}

static KEYS_LOCK: Mutex<()> = Mutex::new(());

fn client(pipe: Arc<Pipe>, path: &Path, launch: fn(u32) -> Result<Agent>) -> Result<()> {
    loop {
        let ask = pipe.message()?;
        // Read and written under the same lock: two phones removed at once must both be gone.
        let one = KEYS_LOCK.lock();
        let mut keys = Keys::load(path).ok_or_else(|| fail("chaves"))?;
        match ask[0] {
            b'S' => {
                drop(one);
                let list: Vec<String> = keys.phones.iter().map(|(k, _)| secure::hex(k)).collect();
                pipe.send(format!("{VERSION} {}", list.join(" ")).trim_end().as_bytes())?;
            }
            // Taking access away needs no proof: at worst someone has to authorize the phone again.
            b'F' => {
                keys.phones.retain(|(k, _)| k != &ask[1..]);
                let saved = keys.save().is_ok();
                drop(one);
                pipe.send(if saved { b"ok" } else { b"no" })?;
            }
            b'H' => {
                drop(one);
                let Some((opener, sealer, reply)) = secure::accept(&keys.secret, &ask[1..], |p| keys.phones.iter().any(|(k, _)| k == p)) else {
                    pipe.send(b"N")?;
                    continue;
                };
                pipe.send(&[b"H", reply.as_slice()].concat())?;
                return session(pipe, opener, sealer, launch);
            }
            _ => return Err(fail("pedido")),
        }
    }
}

fn session(pipe: Arc<Pipe>, mut opener: secure::Opener, mut sealer: secure::Sealer, launch: fn(u32) -> Result<Agent>) -> Result<()> {
    // The agent only starts once a message opens: knowing a public key is not enough to start a SYSTEM process.
    let mut command = |data: Vec<u8>| -> Result<String> {
        let text = opener.open(&data).and_then(|p| String::from_utf8(p).ok()).ok_or_else(|| fail("cifra"))?;
        if text.contains(['\n', '\r']) { Err(fail("comando")) } else { Ok(text) }
    };
    let first = command(pipe.message()?)?;
    let mut id = 0;
    unsafe { GetNamedPipeClientSessionId(pipe.0, &mut id)? };
    let Agent { mut stdin, mut stdout, process } = launch(id)?;
    let out = pipe.clone();
    let reader = thread::spawn(move || {
        loop {
            let mut len = [0u8; 4];
            if stdout.read_exact(&mut len).is_err() {
                break;
            }
            let len = u32::from_le_bytes(len) as usize;
            if len == 0 || len > MAX_OUT {
                break;
            }
            let mut data = vec![0u8; len];
            if stdout.read_exact(&mut data).is_err() {
                break;
            }
            let Some(sealed) = sealer.seal(&data) else { break };
            if out.send(&sealed).is_err() {
                break;
            }
        }
        // Agent gone: the phone finds out by the connection closing.
        unsafe {
            let _ = CancelIoEx(out.0, None);
        }
    });
    let mut line = first;
    let ended = loop {
        if let Err(err) = writeln!(stdin, "{line}") {
            break Err(Error::from(err));
        }
        match pipe.message().and_then(&mut command) {
            Ok(next) => line = next,
            Err(err) => break Err(err),
        }
    };
    // Closing stdin releases every key and ends the agent.
    drop(stdin);
    unsafe {
        if WaitForSingleObject(process, 3000) != WAIT_OBJECT_0 {
            let _ = TerminateProcess(process, 1);
        }
        let _ = CloseHandle(process);
        // A client that stopped reading would hold the other thread in its write forever.
        while !reader.is_finished() {
            let _ = CancelIoEx(pipe.0, None);
            thread::sleep(Duration::from_millis(20));
        }
    }
    let _ = reader.join();
    ended
}

// ---------- agente na sessao do usuario ----------

struct Agent {
    stdin: File,
    stdout: File,
    process: HANDLE,
}

static LAUNCH: Mutex<()> = Mutex::new(());

/// This same program, as SYSTEM, in the session (and window station) of whoever is at the PC.
fn launch(session: u32) -> Result<Agent> {
    // One at a time: two launches at once would inherit each other's handles.
    let _one = LAUNCH.lock();
    unsafe {
        let inherit = SECURITY_ATTRIBUTES { nLength: size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: std::ptr::null_mut(), bInheritHandle: true.into() };
        let (mut in_read, mut in_write, mut out_read, mut out_write) = (HANDLE::default(), HANDLE::default(), HANDLE::default(), HANDLE::default());
        CreatePipe(&mut in_read, &mut in_write, Some(&inherit), 0)?;
        CreatePipe(&mut out_read, &mut out_write, Some(&inherit), 0)?;
        let (stdin, stdout) = (File::from_raw_handle(in_write.0), File::from_raw_handle(out_read.0));
        SetHandleInformation(in_write, HANDLE_FLAG_INHERIT.0, HANDLE_FLAGS(0))?;
        SetHandleInformation(out_read, HANDLE_FLAG_INHERIT.0, HANDLE_FLAGS(0))?;

        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &mut token)?;
        let mut mine = HANDLE::default();
        let copied = DuplicateTokenEx(token, TOKEN_ALL_ACCESS, None, SecurityImpersonation, TokenPrimary, &mut mine);
        let _ = CloseHandle(token);
        copied?;
        let exe = std::env::current_exe().map_err(Error::from)?;
        let mut line: Vec<u16> = format!("\"{}\" agent\0", exe.display()).encode_utf16().collect();
        let mut desktop: Vec<u16> = "winsta0\\default\0".encode_utf16().collect();
        let startup = STARTUPINFOW {
            cb: size_of::<STARTUPINFOW>() as u32,
            lpDesktop: PWSTR(desktop.as_mut_ptr()),
            dwFlags: STARTF_USESTDHANDLES,
            hStdInput: in_read,
            hStdOutput: out_write,
            ..Default::default()
        };
        let mut info = PROCESS_INFORMATION::default();
        let started = SetTokenInformation(mine, TokenSessionId, (&session as *const u32).cast(), size_of::<u32>() as u32).and_then(|_| {
            CreateProcessAsUserW(Some(mine), &HSTRING::from(exe.as_path()), Some(PWSTR(line.as_mut_ptr())), None, None, true, CREATE_NO_WINDOW, None, None, &startup, &mut info)
        });
        let _ = (CloseHandle(mine), CloseHandle(in_read), CloseHandle(out_write));
        started?;
        let _ = CloseHandle(info.hThread);
        Ok(Agent { stdin, stdout, process: info.hProcess })
    }
}

// ---------- servico ----------

struct Status(SERVICE_STATUS_HANDLE);
unsafe impl Send for Status {}
unsafe impl Sync for Status {}
static STATUS: OnceLock<Status> = OnceLock::new();

fn report(state: SERVICE_STATUS_CURRENT_STATE) {
    let status = SERVICE_STATUS {
        dwServiceType: SERVICE_WIN32_OWN_PROCESS,
        dwCurrentState: state,
        dwControlsAccepted: SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN,
        ..Default::default()
    };
    if let Some(handle) = STATUS.get() {
        unsafe {
            let _ = SetServiceStatus(handle.0, &status);
        }
    }
}

unsafe extern "system" fn control(code: u32) {
    if code == SERVICE_CONTROL_STOP || code == SERVICE_CONTROL_SHUTDOWN {
        report(SERVICE_STOPPED);
        std::process::exit(0); // the agents end with their stdin
    }
}

unsafe extern "system" fn service_main(_: u32, _: *mut PWSTR) {
    let Ok(handle) = (unsafe { RegisterServiceCtrlHandlerW(SERVICE, Some(control)) }) else { return };
    let _ = STATUS.set(Status(handle));
    report(SERVICE_RUNNING);
    if let Ok(folder) = folder() {
        let _ = serve(PIPE, folder.join(KEYS), launch);
    }
    report(SERVICE_STOPPED);
}

fn run_service() -> Result<()> {
    let mut name: Vec<u16> = "VisorControl\0".encode_utf16().collect();
    let table = [SERVICE_TABLE_ENTRYW { lpServiceName: PWSTR(name.as_mut_ptr()), lpServiceProc: Some(service_main) }, SERVICE_TABLE_ENTRYW::default()];
    unsafe { StartServiceCtrlDispatcherW(table.as_ptr()) }
}

// ---------- instalar e remover (ja com permissao de administrador) ----------

/// Stops it and waits: the file cannot be replaced while in use.
unsafe fn stop(service: SC_HANDLE) {
    unsafe {
        let mut status = SERVICE_STATUS::default();
        let _ = ControlService(service, SERVICE_CONTROL_STOP, &mut status);
        for _ in 0..50 {
            if QueryServiceStatus(service, &mut status).is_err() || status.dwCurrentState == SERVICE_STOPPED {
                break;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }
}

fn install(phone: &str, name: &str, sid: &str) -> Result<()> {
    let key = secure::unhex(phone).filter(|k| secure::parse_public(k).is_some()).ok_or_else(|| fail("chave"))?;
    let name: String = secure::unhex(name).and_then(|n| String::from_utf8(n).ok()).unwrap_or_default().chars().filter(|c| !c.is_control()).take(40).collect();
    unsafe {
        let mut parsed = PSID::default();
        ConvertStringSidToSidW(&HSTRING::from(sid), &mut parsed)?;
        LocalFree(Some(HLOCAL(parsed.0)));
        if !sid.starts_with("S-1-5-21-") && !sid.starts_with("S-1-12-1-") {
            return Err(fail("usuario")); // a person's account, never a group such as Everyone
        }
        let question = format!(
            "Permitir que \"{name}\" responda a avisos de administrador e desbloqueie este PC?\n\nConfira se o celular mostra este código:\n\n{}\n\nQuem usar esse celular desbloqueado terá controle total do computador.",
            secure::code(&key)
        );
        if MessageBoxW(None, &HSTRING::from(question), w!("Visor"), MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_SETFOREGROUND | MB_TOPMOST) != IDYES {
            return Err(WIN32_ERROR(CANCELLED).into());
        }
        let folder = folder()?;
        std::fs::create_dir_all(&folder).map_err(Error::from)?;
        let (exe, keys) = (folder.join(EXE), folder.join(KEYS));
        let manager = OpenSCManagerW(None, None, SC_MANAGER_CREATE_SERVICE | SC_MANAGER_CONNECT)?;
        if let Ok(old) = OpenServiceW(manager, SERVICE, SERVICE_STOP | SERVICE_QUERY_STATUS) {
            stop(old);
            let _ = CloseServiceHandle(old);
        }
        let me = std::env::current_exe().map_err(Error::from)?;
        if me != exe {
            // The last agent may take a moment to let go of the file.
            let mut tries = 0;
            while let Err(err) = std::fs::copy(&me, &exe) {
                tries += 1;
                if tries == 30 {
                    return Err(err.into());
                }
                thread::sleep(Duration::from_millis(200));
            }
        }
        let mut all = Keys::load(&keys).filter(|k| k.user == sid).unwrap_or_else(|| Keys { path: keys, secret: secure::new_secret(), user: sid.into(), phones: Vec::new() });
        all.phones.retain(|(k, _)| *k != key);
        all.phones.push((key, name));
        if all.phones.len() > MAX_PHONES {
            all.phones.remove(0);
        }
        all.save()?;
        let command = HSTRING::from(format!("\"{}\" service", exe.display()));
        let access = SERVICE_START | SERVICE_CHANGE_CONFIG;
        let service = OpenServiceW(manager, SERVICE, access).or_else(|_| {
            CreateServiceW(manager, SERVICE, w!("Visor Control"), access, SERVICE_WIN32_OWN_PROCESS, SERVICE_AUTO_START, SERVICE_ERROR_NORMAL, &command, None, None, None, None, None)
        })?;
        let mut about: Vec<u16> = "Permite que celulares autorizados respondam a avisos de administrador e desbloqueiem este PC pelo Visor.\0".encode_utf16().collect();
        let _ = ChangeServiceConfig2W(service, SERVICE_CONFIG_DESCRIPTION, Some((&SERVICE_DESCRIPTIONW { lpDescription: PWSTR(about.as_mut_ptr()) } as *const SERVICE_DESCRIPTIONW).cast()));
        let started = StartServiceW(service, None);
        let _ = (CloseServiceHandle(service), CloseServiceHandle(manager));
        started
    }
}

fn uninstall() -> Result<()> {
    unsafe {
        let manager = OpenSCManagerW(None, None, SC_MANAGER_CONNECT)?;
        if let Ok(service) = OpenServiceW(manager, SERVICE, SERVICE_STOP | SERVICE_QUERY_STATUS | DELETE.0) {
            stop(service);
            let gone = DeleteService(service);
            let _ = CloseServiceHandle(service);
            gone?;
        }
        let _ = CloseServiceHandle(manager);
        let folder = folder()?;
        for _ in 0..30 {
            if !folder.exists() || std::fs::remove_dir_all(&folder).is_ok() {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(200));
        }
        Err(fail("pasta"))
    }
}

/// Runs this program again through the Windows permission prompt and waits for the result.
fn elevate(args: &[String]) -> Result<u32> {
    let mut line = args.join(" ");
    if args.first().is_some_and(|a| a == "install") {
        line += &format!(" {}", my_sid()?);
    }
    unsafe {
        let (exe, line) = (HSTRING::from(std::env::current_exe().map_err(Error::from)?.as_path()), HSTRING::from(line));
        let mut info = SHELLEXECUTEINFOW {
            cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS,
            lpVerb: w!("runas"),
            lpFile: PCWSTR(exe.as_ptr()),
            lpParameters: PCWSTR(line.as_ptr()),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        ShellExecuteExW(&mut info)?;
        WaitForSingleObject(info.hProcess, INFINITE);
        let mut code = 1;
        GetExitCodeProcess(info.hProcess, &mut code)?;
        let _ = CloseHandle(info.hProcess);
        Ok(code)
    }
}

fn my_sid() -> Result<String> {
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token)?;
        let mut buf = [0u64; 32];
        let mut len = 0;
        let read = GetTokenInformation(token, TokenUser, Some(buf.as_mut_ptr().cast()), size_of_val(&buf) as u32, &mut len);
        let _ = CloseHandle(token);
        read?;
        let mut text = PWSTR::null();
        ConvertSidToStringSidW((*buf.as_ptr().cast::<TOKEN_USER>()).User.Sid, &mut text)?;
        let sid = text.to_string().map_err(|_| fail("sid"));
        LocalFree(Some(HLOCAL(text.0.cast())));
        sid
    }
}

/// Exit code: 0 = done, 1223 = refused by the person at the PC, 1 = anything else.
fn finish(done: Result<()>) -> u32 {
    match done {
        Ok(()) => 0,
        Err(err) if err.code() == WIN32_ERROR(CANCELLED).to_hresult() => CANCELLED,
        Err(err) => {
            eprintln!("[visor-service] {err}");
            1
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args_ref: Vec<&str> = args.iter().map(String::as_str).collect();
    let code = match args_ref[..] {
        ["service"] => finish(run_service()),
        ["agent"] => {
            agent::run();
            0
        }
        ["elevate", "install", _, _] | ["elevate", "uninstall"] => match elevate(&args[1..]) {
            Ok(code) => code,
            Err(err) => finish(Err(err)),
        },
        ["install", phone, name, sid] => finish(install(phone, name, sid)),
        ["uninstall"] => finish(uninstall()),
        #[cfg(debug_assertions)]
        ["serve", pipe, keys, phone] => finish(debug_serve(pipe, keys, phone)),
        _ => 1,
    };
    // process::exit and not ExitCode, which holds only a byte (1223 would become something else).
    std::process::exit(code as i32);
}

/// Tests without a service or administrator: same pipe, same encryption, agent with the user's own rights.
#[cfg(debug_assertions)]
fn debug_serve(pipe: &str, keys: &str, phone: &str) -> Result<()> {
    use std::process::{Command, Stdio};
    let user = my_sid()?;
    let all = Keys { path: keys.into(), secret: secure::new_secret(), user: user.clone(), phones: vec![(secure::unhex(phone).unwrap(), "teste".into())] };
    let mut text = format!("secret {}\nuser {user}\n", secure::hex(&all.secret.to_bytes()));
    text += &format!("phone {phone} teste\n");
    std::fs::write(keys, text).map_err(Error::from)?;
    fn local(_: u32) -> Result<Agent> {
        use std::os::windows::io::IntoRawHandle;
        let mut child = Command::new(std::env::current_exe().map_err(Error::from)?).arg("agent").stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().map_err(Error::from)?;
        let (stdin, stdout) = (child.stdin.take().unwrap().into_raw_handle(), child.stdout.take().unwrap().into_raw_handle());
        unsafe { Ok(Agent { stdin: File::from_raw_handle(stdin), stdout: File::from_raw_handle(stdout), process: HANDLE(child.into_raw_handle()) }) }
    }
    serve(pipe, keys.into(), local)
}
