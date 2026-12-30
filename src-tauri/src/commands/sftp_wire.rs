//! Decode SFTP paths that ssh2's Windows API unconditionally interprets as UTF-8.
use super::*;
use std::io::{Error, ErrorKind, Result as Io};
fn invalid() -> Error {
    Error::new(ErrorKind::InvalidData, "Invalid SFTP v3 reply")
}
fn take<'a>(data: &mut &'a [u8], n: usize) -> Io<&'a [u8]> {
    let (a, b) = data.split_at_checked(n).ok_or_else(invalid)?;
    *data = b;
    Ok(a)
}
fn num<const N: usize>(data: &mut &[u8]) -> Io<[u8; N]> {
    take(data, N)?.try_into().map_err(|_| invalid())
}
fn u32be(data: &mut &[u8]) -> Io<u32> {
    Ok(u32::from_be_bytes(num(data)?))
}
fn field<'a>(data: &mut &'a [u8]) -> Io<&'a [u8]> {
    let n = u32be(data)?;
    take(data, n as usize)
}
fn packet(ch: &mut ssh2::Channel) -> Io<Vec<u8>> {
    let mut len = [0; 4];
    ch.read_exact(&mut len)?;
    let n = u32::from_be_bytes(len) as usize;
    if n > 1024 * 1024 {
        return Err(invalid());
    }
    let mut bytes = vec![0; n];
    ch.read_exact(&mut bytes)?;
    Ok(bytes)
}
fn start(c: &SftpConn) -> Io<ssh2::Channel> {
    let mut ch = c.session.channel_session()?;
    ch.subsystem("sftp")?;
    ch.write_all(&[0, 0, 0, 5, 1, 0, 0, 0, 3])?;
    let init = packet(&mut ch)?;
    if !init.starts_with(&[2, 0, 0, 0, 3]) {
        return Err(invalid());
    }
    Ok(ch)
}
fn request(ch: &mut ssh2::Channel, op: u8, fields: &[&[u8]]) -> Io<Vec<u8>> {
    let len = 5 + fields.iter().map(|s| 4 + s.len()).sum::<usize>();
    let mut msg = Vec::with_capacity(len + 4);
    msg.extend_from_slice(&(len as u32).to_be_bytes());
    msg.extend_from_slice(&[op, 0, 0, 0, 1]);
    for s in fields {
        msg.extend_from_slice(&(s.len() as u32).to_be_bytes());
        msg.extend_from_slice(s)
    }
    ch.write_all(&msg)?;
    let reply = packet(ch)?;
    if reply.get(1..5) != Some(&[0, 0, 0, 1]) {
        return Err(invalid());
    }
    Ok(reply)
}
// ssh2's path-returning APIs panic on invalid UTF-8 on Windows. Decode the
// protocol reply without turning an unaddressable name into a different file.
pub(super) fn read_path(c: &SftpConn, path: &Path, link: bool) -> Result<PathBuf, ssh2::Error> {
    let invalid = || ssh2::Error::new(ErrorCode::Session(-31), "Invalid SFTP path reply");
    let io = |_: Error| ssh2::Error::last_session_error(&c.session).unwrap_or_else(invalid);
    let mut ch = start(c).map_err(io)?;
    let path = path.to_str().ok_or_else(invalid)?;
    let reply = request(&mut ch, if link { 19 } else { 16 }, &[path.as_bytes()]).map_err(io)?;
    let mut data = &reply[5..];
    let n = u32be(&mut data).map_err(io)?;
    if reply[0] == 101 {
        return Err(ssh2::Error::from_errno(ErrorCode::SFTP(n as i32)));
    }
    if reply[0] != 104 || n != 1 {
        return Err(invalid());
    }
    let name = field(&mut data).map_err(io)?;
    Ok(match std::str::from_utf8(name) {
        Ok(s) => PathBuf::from(s),
        Err(_) => PathBuf::from(format!("{}\0", String::from_utf8_lossy(name))),
    })
}
pub(super) fn list(
    c: &SftpConn,
    dir: &Path,
    max: usize,
) -> Result<Option<Vec<(PathBuf, FileStat)>>, ssh2::Error> {
    let malformed = || ssh2::Error::new(ErrorCode::Session(-31), "Invalid SFTP directory reply");
    let io = |_: Error| ssh2::Error::last_session_error(&c.session).unwrap_or_else(malformed);
    let mut ch = start(c).map_err(io)?;
    let name = dir.to_str().ok_or_else(malformed)?;
    // ssh2 normalizes separators in its path API; match it for local joins on Windows.
    #[cfg(windows)]
    let name = name.replace('\\', "/");
    let reply = request(&mut ch, 11, &[name.as_bytes()]).map_err(io)?;
    let status = |data: &mut &[u8]| {
        u32be(data)
            .map(|n| ssh2::Error::from_errno(ErrorCode::SFTP(n as i32)))
            .map_err(io)
    };
    let mut data = &reply[5..];
    if reply[0] == 101 {
        return Err(status(&mut data)?);
    }
    if reply[0] != 102 {
        return Err(malformed());
    }
    let handle = field(&mut data).map_err(io)?;
    let mut entries = Vec::new();
    loop {
        let reply = request(&mut ch, 12, &[handle]).map_err(io)?;
        let mut data = &reply[5..];
        if reply[0] == 101 {
            let error = status(&mut data)?;
            return if error.code() == ErrorCode::SFTP(1) {
                Ok(Some(entries))
            } else {
                Err(error)
            };
        }
        if reply[0] != 104 {
            return Err(malformed());
        }
        let n = u32be(&mut data).map_err(io)?;
        if n == 0 {
            return Err(malformed());
        }
        for _ in 0..n {
            let name = field(&mut data).map_err(io)?;
            let _longname = field(&mut data).map_err(io)?;
            let flags = u32be(&mut data).map_err(io)?;
            let mut stat = FileStat {
                size: None,
                uid: None,
                gid: None,
                perm: None,
                atime: None,
                mtime: None,
            };
            if flags & 1 != 0 {
                stat.size = Some(u64::from_be_bytes(num(&mut data).map_err(io)?))
            }
            if flags & 2 != 0 {
                stat.uid = Some(u32be(&mut data).map_err(io)?);
                stat.gid = Some(u32be(&mut data).map_err(io)?)
            }
            if flags & 4 != 0 {
                stat.perm = Some(u32be(&mut data).map_err(io)?)
            }
            if flags & 8 != 0 {
                stat.atime = Some(u32be(&mut data).map_err(io)? as u64);
                stat.mtime = Some(u32be(&mut data).map_err(io)? as u64)
            }
            if flags & 0x80000000 != 0 {
                for _ in 0..u32be(&mut data).map_err(io)? {
                    field(&mut data).map_err(io)?;
                    field(&mut data).map_err(io)?;
                }
            }
            if name == b"." || name == b".." {
                continue;
            }
            if entries.len() == max {
                return Ok(None);
            }
            let path = match std::str::from_utf8(name) {
                Ok(s) => PathBuf::from(s),
                Err(_) => PathBuf::from(format!("{}\0", String::from_utf8_lossy(name))),
            };
            entries.push((path, stat));
        }
    }
}
