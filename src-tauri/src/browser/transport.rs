//! The socket between the browser host and the running Badami, and the two ways
//! messages are cut into pieces: by line on the socket, by length for browsers.

use std::io::{self, Read, Write};
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use zeroize::Zeroizing;

pub use link::{connect, Listener};

/// Browsers don't take more than this from a host.
pub const MAX_MESSAGE: usize = 1024 * 1024;

/// JSON that can hold a password
pub type Message = Zeroizing<Vec<u8>>;

fn too_long() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "message is too long")
}

pub struct Lines<R> {
    input: BufReader<R>,
    line: Message,
}

impl<R: AsyncRead + Unpin> Lines<R> {
    pub fn new(input: R) -> Self {
        Self { input: BufReader::new(input), line: Message::default() }
    }

    /// The next line without its end, or `None` when the other side is gone.
    /// Dropping the future loses nothing, so it works in `select!`.
    pub async fn next(&mut self) -> io::Result<Option<Message>> {
        loop {
            let bytes = self.input.fill_buf().await?;
            if bytes.is_empty() {
                return Ok(None);
            }
            let end = bytes.iter().position(|&byte| byte == b'\n');
            let part = end.unwrap_or(bytes.len());
            if self.line.len() + part > MAX_MESSAGE {
                return Err(too_long());
            }
            self.line.extend_from_slice(&bytes[..part]);
            self.input.consume(part + usize::from(end.is_some()));
            if end.is_some() {
                return Ok(Some(std::mem::take(&mut self.line)));
            }
        }
    }
}

/// A message from the browser, or `None` when it closed the pipe.
pub fn read_frame(input: &mut impl Read) -> io::Result<Option<Message>> {
    let mut length = [0; 4];
    match input.read_exact(&mut length) {
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        result => result?,
    }
    let length = u32::from_ne_bytes(length) as usize;
    if length > MAX_MESSAGE {
        return Err(too_long());
    }
    let mut message = Zeroizing::new(vec![0; length]);
    input.read_exact(&mut message)?;
    Ok(Some(message))
}

pub fn write_frame(output: &mut impl Write, message: &[u8]) -> io::Result<()> {
    output.write_all(&(message.len() as u32).to_ne_bytes())?;
    output.write_all(message)?;
    output.flush()
}

#[cfg(unix)]
mod link {
    use std::fs::{self, DirBuilder, File, Permissions, TryLockError};
    use std::io;
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    use std::path::{Path, PathBuf};
    use tokio::net::{UnixListener, UnixStream};

    const SOCKET: &str = "browser.sock";

    fn is_same_user(stream: &UnixStream) -> bool {
        stream.peer_cred().is_ok_and(|peer| peer.uid() == unsafe { libc::geteuid() })
    }

    pub async fn connect(dir: &Path) -> io::Result<UnixStream> {
        let stream = UnixStream::connect(dir.join(SOCKET)).await?;
        if !is_same_user(&stream) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(stream)
    }

    pub struct Listener {
        socket: UnixListener,
        path: PathBuf,
        /// Released by the system when Badami crashes, unlike the socket file
        _lock: File,
    }

    impl Listener {
        /// `None` while another Badami answers the browsers.
        pub fn bind(dir: &Path) -> io::Result<Option<Self>> {
            DirBuilder::new().recursive(true).mode(0o700).create(dir)?;
            fs::set_permissions(dir, Permissions::from_mode(0o700))?;
            let lock = File::create(dir.join("browser.lock"))?;
            match lock.try_lock() {
                Ok(()) => {}
                Err(TryLockError::WouldBlock) => return Ok(None),
                Err(TryLockError::Error(e)) => return Err(e),
            }
            let path = dir.join(SOCKET);
            match fs::remove_file(&path) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
            let socket = UnixListener::bind(&path)?;
            fs::set_permissions(&path, Permissions::from_mode(0o600))?;
            Ok(Some(Self { socket, path, _lock: lock }))
        }

        pub async fn accept(&mut self) -> io::Result<UnixStream> {
            loop {
                let (stream, _) = self.socket.accept().await?;
                if is_same_user(&stream) {
                    return Ok(stream);
                }
            }
        }
    }

    impl Drop for Listener {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(windows)]
mod link {
    use sha2::{Digest, Sha256};
    use std::ffi::c_void;
    use std::io;
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;
    use std::ptr::null_mut;
    use tokio::net::windows::named_pipe::{
        ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions,
    };
    use windows_sys::Win32::Foundation::{
        CloseHandle, LocalFree, ERROR_ACCESS_DENIED, ERROR_PIPE_BUSY, HANDLE,
    };
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
        GetSecurityInfo, SE_KERNEL_OBJECT,
    };
    use windows_sys::Win32::Security::{
        GetTokenInformation, TokenUser, OWNER_SECURITY_INFORMATION, PSID, SECURITY_ATTRIBUTES,
        TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    fn pipe_name(dir: &Path) -> String {
        let hash = Sha256::digest(dir.to_string_lossy().as_bytes());
        let hash: String = hash[..16].iter().map(|byte| format!("{byte:02x}")).collect();
        format!(r"\\.\pipe\com.khalid.badami.browser-{hash}")
    }

    fn check(ok: i32) -> io::Result<()> {
        if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
    }

    unsafe fn sid_text(sid: PSID) -> io::Result<String> {
        let mut text = null_mut();
        check(ConvertSidToStringSidW(sid, &mut text))?;
        let length = (0..).take_while(|&i| *text.add(i) != 0).count();
        let result = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));
        LocalFree(text.cast());
        Ok(result)
    }

    fn user_sid() -> io::Result<String> {
        unsafe {
            let mut token: HANDLE = null_mut();
            check(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token))?;
            // Aligned for TOKEN_USER, with room for the largest SID behind it
            let mut buffer = [0u64; 32];
            let mut length = 0;
            let result = check(GetTokenInformation(
                token,
                TokenUser,
                buffer.as_mut_ptr().cast(),
                size_of_val(&buffer) as u32,
                &mut length,
            ));
            CloseHandle(token);
            result?;
            sid_text((*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid)
        }
    }

    /// Someone else can make a pipe with our name first, but not in our name.
    fn is_ours(pipe: &NamedPipeClient) -> io::Result<bool> {
        unsafe {
            let mut owner: PSID = null_mut();
            let mut descriptor = null_mut();
            let error = GetSecurityInfo(
                pipe.as_raw_handle() as HANDLE,
                SE_KERNEL_OBJECT,
                OWNER_SECURITY_INFORMATION,
                &mut owner,
                null_mut(),
                null_mut(),
                null_mut(),
                &mut descriptor,
            );
            if error != 0 {
                return Err(io::Error::from_raw_os_error(error as i32));
            }
            let owner = sid_text(owner);
            LocalFree(descriptor);
            Ok(owner? == user_sid()?)
        }
    }

    pub async fn connect(dir: &Path) -> io::Result<NamedPipeClient> {
        let pipe = ClientOptions::new().open(pipe_name(dir)).map_err(|e| {
            if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) {
                io::ErrorKind::WouldBlock.into()
            } else {
                e
            }
        })?;
        if !is_ours(&pipe)? {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(pipe)
    }

    /// A pipe that only this user can open.
    fn make_pipe(name: &str, first: bool) -> io::Result<NamedPipeServer> {
        let sid = user_sid()?;
        let rules: Vec<u16> =
            format!("O:{sid}D:P(A;;GA;;;{sid})").encode_utf16().chain([0]).collect();
        unsafe {
            let mut descriptor: *mut c_void = null_mut();
            check(ConvertStringSecurityDescriptorToSecurityDescriptorW(
                rules.as_ptr(),
                1,
                &mut descriptor,
                null_mut::<u32>(),
            ))?;
            let mut attributes = SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: descriptor,
                bInheritHandle: 0,
            };
            let pipe = ServerOptions::new()
                .first_pipe_instance(first)
                .reject_remote_clients(true)
                .create_with_security_attributes_raw(name, (&raw mut attributes).cast());
            LocalFree(descriptor);
            pipe
        }
    }

    pub struct Listener {
        name: String,
        next: NamedPipeServer,
    }

    impl Listener {
        /// `None` while another Badami answers the browsers.
        pub fn bind(dir: &Path) -> io::Result<Option<Self>> {
            std::fs::create_dir_all(dir)?;
            let name = pipe_name(dir);
            match make_pipe(&name, true) {
                Ok(next) => Ok(Some(Self { name, next })),
                Err(e) if e.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => Ok(None),
                Err(e) => Err(e),
            }
        }

        pub async fn accept(&mut self) -> io::Result<NamedPipeServer> {
            self.next.connect().await?;
            let next = make_pipe(&self.name, false)?;
            Ok(std::mem::replace(&mut self.next, next))
        }
    }
}
