use super::*;
use std::io::Cursor;
fn env(k: &str) -> String {
    std::env::var(format!("BADAMI_TEST_{k}")).unwrap()
}
fn login(only: bool) -> SshLogin {
    SshLogin {
        host: env("SSH_HOST"),
        port: env("SSH_PORT").parse().unwrap(),
        username: env(if only { "SFTP_ONLY_USER" } else { "SSH_USER" }),
        auth_type: "password".into(),
        password: Some(env("SSH_PASSWORD")),
        pem_content: None,
        passphrase: None,
    }
}
fn open(only: bool) -> SftpConn {
    SftpConn::open(&login(only), |_| Ok(())).unwrap()
}
fn token() -> Transfer {
    Transfer::testing(Arc::new(AtomicBool::new(false)))
}
fn shell(c: &SftpConn, cmd: &str) -> String {
    let out = c.quick_script(cmd).unwrap().unwrap();
    assert_eq!(
        out.code,
        0,
        "{cmd}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap()
}
struct Tree {
    c: SftpConn,
    root: String,
}
impl Tree {
    fn new(only: bool) -> Self {
        let c = open(only);
        let home = c.sftp.realpath(Path::new(".")).unwrap();
        let base = home.join("files");
        let _ = c.sftp.mkdir(&base, 0o700);
        let p = base.join(format!("test-{:016x}", rand::random::<u64>()));
        c.sftp.mkdir(&p, 0o700).unwrap();
        Self {
            c,
            root: p.to_str().unwrap().into(),
        }
    }
    fn p(&self, n: &str) -> String {
        format!("{}/{n}", self.root)
    }
    fn write(&self, n: &str, data: &[u8]) {
        self.c.create_file(&self.p(n), data).unwrap();
    }
    fn dir(&self, n: &str) {
        self.c.sftp.mkdir(Path::new(&self.p(n)), 0o755).unwrap();
    }
    fn task(&self, q: Value) -> Result<TaskResult, String> {
        run_task(&self.c, &token(), serde_json::from_value(q).unwrap())
    }
    fn content(&self, n: &str) -> String {
        self.c.read_text(&self.p(n)).unwrap().content
    }
}
impl Drop for Tree {
    fn drop(&mut self) {
        let _ = self.c.delete_recursive(&self.root, &token());
    }
}

#[test]
#[ignore = "requires Badami Linux test VM"]
fn copy_move_conflicts_and_names() {
    let a = Tree::new(false);
    let n = "- Ré '＊*\n.txt";
    a.dir("src");
    a.dir("to");
    let src = a.p(&format!("src/{n}"));
    let dst = a.p("to");
    for kind in ["copy", "move"] {
        for conflict in ["fail", "skip", "replace", "keepBoth"] {
            if a.c.sftp.lstat(Path::new(&src)).is_err() {
                a.c.create_file(&src, b"new").unwrap();
            }
            let old = format!("{dst}/{n}");
            a.c.replace_file(&old, &mut Cursor::new(b"old"), None, &mut |_| Ok(()))
                .unwrap();
            let r = a.task(json!({"kind":kind,"paths":[src],"toDir":dst,"conflict":conflict}));
            match conflict {
                "fail" => assert!(r.unwrap_err().starts_with(FILE_EXISTS)),
                "skip" => assert_eq!(r.unwrap().skipped.len(), 1),
                "replace" => assert_eq!(
                    a.c.read_text(&r.unwrap().created[0]).unwrap().content,
                    "new"
                ),
                _ => {
                    let out = r.unwrap();
                    assert!(
                        out.created[0].ends_with(" copy.txt")
                            || out.created[0].ends_with(" copy 2.txt")
                    );
                    assert_eq!(a.c.read_text(&old).unwrap().content, "old");
                }
            }
        }
    }
    assert!(a
        .task(json!({"kind":"copy","paths":[a.p("src")],"toDir":a.p("src"),"conflict":"replace"}))
        .unwrap_err()
        .contains("inside"));
    shell(
        &a.c,
        &format!(
            "cd {} && touch \"$(printf 'odd\\377')\" && ln -s absent broken",
            shell_quote(&a.root)
        ),
    );
    let listing = a.c.list(Path::new(&a.root)).unwrap();
    let wire = wire::list(&a.c, Path::new(&a.root), usize::MAX)
        .unwrap()
        .unwrap();
    assert!(wire
        .iter()
        .any(|(n, _)| n.to_string_lossy().ends_with("odd�\0")));
    assert!(wire
        .iter()
        .any(|(n, s)| n == Path::new("broken") && s.file_type().is_symlink()));
    assert!(wire::list(&a.c, Path::new(&a.root), 0).unwrap().is_none());
    assert_eq!(
        wire::read_path(&a.c, Path::new(&a.p("broken")), true).unwrap(),
        Path::new("absent")
    );
    assert_eq!(
        wire::read_path(&a.c, Path::new(&a.root), false).unwrap(),
        Path::new(&a.root)
    );
    #[cfg(unix)]
    assert!(listing.iter().any(|(n, _)| n.to_str().is_none()));
    assert!(listing
        .iter()
        .any(|(n, s)| n == Path::new("broken") && s.file_type().is_symlink()));
    let d = details(&a.c, a.p("broken")).unwrap();
    assert_eq!(d.link_target.as_deref(), Some("absent"));
    assert!(d.target_kind.is_none());
    a.c.sftp
        .symlink(Path::new(&dst), Path::new(&a.p("link")))
        .unwrap();
    assert!(a.c.sftp.stat(Path::new(&a.p("link"))).unwrap().is_dir());
    a.task(json!({"kind":"delete","paths":[a.p("link"),a.p("broken")]}))
        .unwrap();
    assert!(a.c.sftp.stat(Path::new(&dst)).unwrap().is_dir());
}

#[test]
#[ignore = "requires Badami Linux test VM"]
fn archives_conflicts_permissions_and_search() {
    let a = Tree::new(false);
    a.dir("src");
    a.write("src/- méd '.*\n.txt", b"zero\nA+b(1)\n");
    for ext in [".tar", ".tar.gz", ".tgz", ".zip", ".gz"] {
        let archive = a.p(&format!("a{ext}"));
        let file = ext == ".gz";
        let source = if file {
            a.p("src/- méd '.*\n.txt")
        } else {
            a.p("src")
        };
        let dest = a.p(&format!("out{ext}"));
        let compress = json!({"kind":"compress","paths":[source],"archive":archive});
        assert_eq!(a.task(compress.clone()).unwrap().created, [archive.clone()]);
        assert!(a.task(compress).unwrap_err().starts_with(FILE_EXISTS));
        let extract = json!({"kind":"extract","archive":archive,"toDir":dest});
        a.task(extract.clone()).unwrap();
        assert!(a.task(extract).unwrap_err().starts_with(FILE_EXISTS));
        a.task(json!({"kind":"extract","archive":archive,"toDir":dest,"conflict":"replace"}))
            .unwrap();
        let p = if file {
            format!("{dest}/a")
        } else {
            format!("{dest}/src/- méd '.*\n.txt")
        };
        assert_eq!(a.c.read_text(&p).unwrap().content, "zero\nA+b(1)\n");
    }
    let build="import tarfile,sys\nfrom pathlib import Path\np=Path(sys.argv[1]);\nfor ext in ['xz','bz2']:\n with tarfile.open(p/('extra.tar.'+ext),'w:'+ext) as t:t.add(p/'src',arcname='src')";
    shell(
        &a.c,
        &format!("python3 -c {} {}", shell_quote(build), shell_quote(&a.root)),
    );
    for ext in ["xz", "bz2"] {
        let result = a.task(
            json!({"kind":"extract","archive":a.p(&format!("extra.tar.{ext}")),"toDir":a.p(ext)}),
        );
        result.unwrap();
        assert_eq!(
            a.content(&format!("{ext}/src/- méd '.*\n.txt")),
            "zero\nA+b(1)\n"
        );
    }
    let src = a.p("src");
    let f = a.p("src/- méd '.*\n.txt");
    let user = env("SSH_USER");
    a.task(json!({"kind":"permissions","paths":[src],"mode":416,"owner":user,"group":user,"recursive":true})).unwrap();
    let d = details(&a.c, f.clone()).unwrap();
    assert_eq!(
        (d.owner, d.group, d.mode),
        (user.clone(), user, Some(0o640))
    );
    assert_eq!(details(&a.c, src.clone()).unwrap().mode, Some(0o750));
    for (query, regex) in [("a+b(1)", false), (r"^a\+b\(\d\)$", true)] {
        let s:SearchResult=job(&a.c,&token(),json!({"kind":"search","path":src,"query":query,"options":{"regex":regex,"caseSensitive":false,"include":"*.js, *.txt"}})).unwrap();
        assert_eq!((s.matches[0].line, &s.matches[0].path), (2, &f));
        assert!(!s.truncated)
    }
    let m: Vec<Measure> = job(&a.c, &token(), json!({"kind":"measure","paths":[src]})).unwrap();
    assert_eq!((m[0].files, m[0].size), (1, 12));
    let hash: Checksum = job(&a.c, &token(), json!({"kind":"checksum","path":f})).unwrap();
    assert_eq!(
        hash.sha256.unwrap(),
        shell(&a.c, &format!("sha256sum < {}", shell_quote(&f)))
            .split_whitespace()
            .next()
            .unwrap()
    );
    a.write("test.png", b"\x89PNG\r\n\x1a\n");
    let img = image(&a.c, &a.p("test.png")).unwrap();
    assert_eq!(
        (img.mime, img.size, img.data.as_str()),
        ("image/png", 8, "iVBORw0KGgo=")
    );
    let p = Path::new("/root/.badami-test");
    assert!(a
        .c
        .create_file(p.to_str().unwrap(), b"")
        .unwrap_err()
        .contains("permission"));
}

#[test]
#[ignore = "requires Badami Linux test VM"]
fn safe_extraction_and_download_url() {
    let a = Tree::new(false);
    a.write("outside", b"unchanged");
    let script = r#"import tarfile,io,sys
from pathlib import Path
r=Path(sys.argv[1]);
for i,(name,target) in enumerate([('../outside',None),(str(r/'outside'),None),('link','../outside'),('x','../../absent')]):
 with tarfile.open(r/('%d.tar'%i),'w') as tar:
  t=tarfile.TarInfo(name)
  if target:t.type=tarfile.SYMTYPE;t.linkname=target
  tar.addfile(t)"#;
    shell(
        &a.c,
        &format!(
            "python3 -c {} {}",
            shell_quote(script),
            shell_quote(&a.root)
        ),
    );
    for i in 0..2 {
        assert!(a
            .task(json!({"kind":"extract","archive":a.p(&format!("{i}.tar")),"toDir":a.p("out")}))
            .is_err());
        assert!(a.c.sftp.lstat(Path::new(&a.p("out"))).is_err());
        assert_eq!(a.content("outside"), "unchanged");
    }
    for (i, name) in [(2, "link"), (3, "x")] {
        let r = a
            .task(json!({"kind":"extract","archive":a.p(&format!("{i}.tar")),"toDir":a.p("out")}))
            .unwrap();
        assert_eq!(r.skipped, [name]);
        assert!(r.created.is_empty());
        assert_eq!(a.content("outside"), "unchanged");
    }
    let server = r#"import http.server,sys,pathlib
class H(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  if self.path=='/redirect':self.send_response(302);self.send_header('Location','file:///etc/hosts');self.end_headers();return
  self.send_response(200);self.end_headers();self.wfile.write(b'downloaded')
s=http.server.HTTPServer(('127.0.0.1',0),H);pathlib.Path(sys.argv[1]).write_text(str(s.server_port));s.serve_forever()"#;
    let cmd=format!("cd {} && (timeout 30 python3 -c {} port </dev/null >/dev/null 2>&1 & echo $! >pid; for i in $(seq 100); do [ -s port ] && break; sleep .02; done; cat port)",shell_quote(&a.root),shell_quote(server));
    let port = shell(&a.c, &cmd);
    let url = format!("http://127.0.0.1:{port}/web.txt");
    let call = |url: &str, replace: bool| {
        a.task(json!({"kind":"downloadUrl","url":url,"replace":replace,"toDir":a.root}))
    };
    call(&url, false).unwrap();
    assert_eq!(a.content("web.txt"), "downloaded");
    assert!(call(&url, false).unwrap_err().starts_with(FILE_EXISTS));
    call(&url, true).unwrap();
    assert!(call(&format!("http://127.0.0.1:{port}/redirect"), false).is_err());
    assert!(call("file:///etc/hosts", false).is_err());
    // Restrict only the test process's PATH, leaving the VM's packages alone.
    a.dir("tools");
    let path = a.p("tools");
    shell(
        &a.c,
        &format!("ln -s \"$(command -v wget)\" {}/wget", shell_quote(&path)),
    );
    let restricted = |q: Value| {
        let encoded = base64::engine::general_purpose::STANDARD.encode(q.to_string());
        let script = format!(
            "{}\nos.environ['PATH']={}\nrun('{}')",
            remote_job::PROGRAM,
            json!(path),
            encoded
        );
        a.c.quick_script(&format!("python3 -c {}", shell_quote(&script)))
            .unwrap()
            .unwrap()
    };
    let q = |url: &str| json!({"kind":"downloadUrl","url":url,"name":"wget.txt","toDir":a.root,"replace":true});
    let out = restricted(q(&url));
    assert_eq!(out.code, 0, "{}", String::from_utf8_lossy(&out.stderr));
    assert_eq!(a.content("wget.txt"), "downloaded");
    let out = restricted(q(&format!("http://127.0.0.1:{port}/redirect")));
    assert_ne!(out.code, 0);
    assert!(String::from_utf8_lossy(&out.stderr).contains("http or https"));
    assert_eq!(a.content("wget.txt"), "downloaded");
    for q in [
        json!({"kind":"compress","archive":a.p("stdlib.zip"),"paths":[a.p("outside")]}),
        json!({"kind":"extract","archive":a.p("stdlib.zip"),"toDir":a.p("stdlib"),"conflict":"fail"}),
    ] {
        let out = restricted(q);
        assert_eq!(out.code, 0, "{}", String::from_utf8_lossy(&out.stderr));
    }
    assert_eq!(a.content("stdlib/outside"), "unchanged");
    shell(&a.c, &format!("kill $(cat {})", a.p("pid")));
}

#[test]
#[ignore = "requires Linux VM and sftp-only account"]
fn folder_roundtrip_and_interrupted_replacement() {
    for only in [false, true] {
        let a = Tree::new(only);
        let t = token();
        assert_eq!(a.c.has_shell().unwrap(), !only);
        let local =
            std::env::temp_dir().join(format!("badami-folders-{:016x}", rand::random::<u64>()));
        fs::create_dir(&local).unwrap();
        let up = local.join("up");
        fs::create_dir_all(up.join(".hidden/empty")).unwrap();
        fs::write(up.join(".hidden/data"), b"ok").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(".hidden", up.join("link")).unwrap();
        let root = a.p("tree");
        let count =
            folders::folder(&a.c, &t, &up, &root, Some(folders::FolderConflict::Replace)).unwrap();
        assert_eq!(count.files, 1);
        assert!(
            folders::folder(&a.c, &t, &up, &root, Some(folders::FolderConflict::Skip))
                .unwrap()
                .skipped
                >= 1
        );
        a.c.sftp
            .symlink(Path::new(".hidden"), Path::new(&a.p("tree/another")))
            .unwrap();
        let down = local.join("down");
        let count = folders::folder(&a.c, &t, &down, &root, None).unwrap();
        assert_eq!((count.files, count.skipped), (1, 1));
        assert!(down.join(".hidden/empty").is_dir());
        assert_eq!(fs::read(down.join(".hidden/data")).unwrap(), b"ok");
        #[cfg(unix)]
        {
            let outside = local.join("outside");
            fs::create_dir(&outside).unwrap();
            let target = local.join("guarded");
            fs::create_dir(&target).unwrap();
            std::os::unix::fs::symlink(&outside, target.join(".hidden")).unwrap();
            assert!(folders::folder(&a.c, &t, &target, &root, None).is_err());
            assert!(fs::read_dir(&outside).unwrap().next().is_none());
        }
        a.c.sftp
            .rename(
                Path::new(&a.p("tree/.hidden/data")),
                Path::new(&a.p("tree/.hidden/renamed")),
                None,
            )
            .unwrap();
        a.c.sftp
            .rename(
                Path::new(&a.p("tree/.hidden/renamed")),
                Path::new(&a.p("tree/.hidden/data")),
                None,
            )
            .unwrap();
        let target = Path::new(&a.root).join("tree/.hidden/data");
        a.c.sftp
            .setstat(
                &target,
                FileStat {
                    perm: Some(0o640),
                    size: None,
                    mtime: None,
                    atime: None,
                    uid: None,
                    gid: None,
                },
            )
            .unwrap();
        a.dir("outside");
        a.dir("guarded");
        a.c.sftp
            .symlink(
                Path::new(&a.p("outside")),
                Path::new(&a.p("guarded/.hidden")),
            )
            .unwrap();
        assert!(folders::folder(
            &a.c,
            &t,
            &up,
            &a.p("guarded"),
            Some(folders::FolderConflict::Replace)
        )
        .is_err());
        assert!(a.c.list(Path::new(&a.p("outside"))).unwrap().is_empty());
        let p = a.p("tree/.hidden/data");
        let meta = details(&a.c, p.clone()).unwrap();
        let data = vec![42u8; CHUNK * 3];
        let err =
            a.c.replace_file(&p, &mut Cursor::new(&data), None, &mut |n| {
                if n >= CHUNK as u64 {
                    Err("CANCELED: stop".into())
                } else {
                    Ok(())
                }
            })
            .unwrap_err();
        assert!(err.starts_with(CANCELED));
        assert_eq!(a.c.read_text(&p).unwrap().content, "ok");
        if only {
            // Stop during the second (in-place) pass, not while staging.
            let reason =
                a.c.replace_file(&p, &mut Cursor::new(&data), None, &mut |n| {
                    if n == data.len() as u64 {
                        let len = a.c.sftp.stat(Path::new(&p)).unwrap().size.unwrap();
                        if len >= CHUNK as u64 && len < n {
                            return Err("CANCELED: stopped copying".into());
                        }
                    }
                    Ok(())
                })
                .unwrap_err();
            assert!(
                reason.starts_with(CANCELED) && reason.contains("incomplete"),
                "{reason}"
            );
            let staged = reason
                .split("version is at ")
                .nth(1)
                .unwrap()
                .trim_end_matches('.');
            let mut recovered = Vec::new();
            a.c.sftp
                .open(Path::new(staged))
                .unwrap()
                .read_to_end(&mut recovered)
                .unwrap();
            assert_eq!(recovered, data);
        }
        a.c.replace_file(&p, &mut Cursor::new(b"changed"), None, &mut |_| Ok(()))
            .unwrap();
        let now = details(&a.c, p.clone()).unwrap();
        assert_eq!(
            (meta.mode, meta.uid, meta.gid),
            (now.mode, now.uid, now.gid)
        );
        let target = down.join(".hidden/data");
        a.c.download(&p, target.to_str().unwrap(), &mut |n, _| {
            if n > 0 {
                Err("CANCELED: stop".into())
            } else {
                Ok(())
            }
        })
        .unwrap_err();
        assert_eq!(fs::read(target).unwrap(), b"ok");
        a.c.delete_recursive(&root, &t).unwrap();
        assert!(a.c.sftp.stat(Path::new(&root)).is_err());
        if only {
            assert!(a
                .task(json!({"kind":"compress","paths":[a.p("something")],"archive":a.p("a.tar")}))
                .unwrap_err()
                .contains("shell access"));
        }
        fs::remove_dir_all(local).unwrap();
    }
}

#[test]
#[ignore = "requires Badami Linux test VM"]
fn large_listing_cancel_and_browse() {
    let tree = Tree::new(false);
    let s = Arc::new(SftpSession::connect(Arc::new(|| Ok(open(false)))).unwrap());
    let c = &tree.c;
    let src = tree.p("large");
    tree.dir("large");
    tree.dir("dest");
    tree.write("keep", b"old");
    shell(
        c,
        &format!(
            "cd {} && python3 -c {}",
            shell_quote(&src),
            shell_quote("for n in range(20000): open(str(n),'w').close()")
        ),
    );
    let at = Instant::now();
    let entries = list_entries(&s, &src, &token()).unwrap();
    assert_eq!(entries.len(), 20000);
    assert!(entries
        .iter()
        .all(|e| e.mode.is_some() && !e.owner.is_empty()));
    eprintln!("20,000 sorted entries with metadata: {:?}", at.elapsed());
    drop(entries);
    for kind in ["copy", "compress", "delete"] {
        let req = match kind {
            "copy" => json!({"kind":kind,"paths":[src],"toDir":tree.p("dest"),"conflict":"fail"}),
            "compress" => json!({"kind":kind,"paths":[src],"archive":tree.p("a.tgz")}),
            _ => json!({"kind":kind,"paths":[src]}),
        };
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        let session = s.clone();
        let (started, info) = std::sync::mpsc::channel();
        let task = std::thread::spawn(move || {
            let t = Transfer::testing(flag);
            session.side(&t, |conn| {
                started.send(shell(conn, "echo $PPID")).unwrap();
                run_task(conn, &t, serde_json::from_value(req).unwrap())
            })
        });
        let dest = tree.p("dest");
        let monitor = if kind == "delete" {
            format!(
                "pgrep -f {} | head -1",
                shell_quote(&format!("^rm -rf -- {src}$"))
            )
        } else {
            format!(
                "find {} -maxdepth 1 -name '.badami-*' -print -quit",
                shell_quote(if kind == "copy" { &dest } else { &tree.root })
            )
        };
        let cmd=format!("for i in $(seq 300); do v=$({monitor}); [ -z \"$v\" ] || {{ echo \"$v\";exit 0; }}; sleep .01;done;exit 1");
        let witness = shell(c, &cmd);
        let sshd = info.recv_timeout(Duration::from_secs(3)).unwrap();
        let group=shell(c,&format!("supervisor=$(pgrep -P {} -x sh |head -1); ps --no-header -o pid,pgid --ppid \"$supervisor\" |awk '$1==$2 {{print $1;exit}}'",sshd.trim()));
        let group: u32 = group.trim().parse().expect("running remote process group");
        assert!(!witness.trim().is_empty());
        let at = Instant::now();
        list_entries(&s, &tree.root, &token()).unwrap();
        let elapsed = at.elapsed();
        eprintln!("browse during {kind}: {elapsed:?}");
        assert!(elapsed < Duration::from_millis(300));
        cancel.store(true, Ordering::Relaxed);
        assert!(task.join().unwrap().unwrap_err().starts_with(CANCELED));
        shell(c, &format!("! /bin/kill -0 -- -{group} 2>/dev/null"));
        if kind == "delete" {
            assert!(!shell(
                c,
                &format!("test ! -d /proc/{} && echo gone", witness.trim())
            )
            .is_empty())
        } else {
            assert!(!Path::new(witness.trim()).as_os_str().is_empty());
            assert!(c.sftp.lstat(Path::new(witness.trim())).is_err());
        }
        assert_eq!(tree.content("keep"), "old");
        assert!(c.sftp.lstat(Path::new(&tree.p("a.tgz"))).is_err());
        assert!(c.sftp.lstat(Path::new(&tree.p("dest/large"))).is_err());
    }
}

#[test]
#[ignore = "requires Linux VM with mount permission via sudo"]
fn disk_full_does_not_replace_the_target() {
    let a = Tree::new(false);
    a.dir("limited");
    let dir = a.p("limited");
    shell(
        &a.c,
        &format!(
            "sudo mount -t tmpfs -o size=128k,uid=$(id -u),gid=$(id -g) tmpfs {}",
            shell_quote(&dir)
        ),
    );
    struct Mount<'a>(&'a SftpConn, String);
    impl Drop for Mount<'_> {
        fn drop(&mut self) {
            let _ = self
                .0
                .quick_script(&format!("sudo umount -- {}", shell_quote(&self.1)));
        }
    }
    let _mount = Mount(&a.c, dir.clone());
    let s = space(&a.c, &dir).unwrap().expect("disk space");
    assert!(s.total <= 128 * 1024 && s.free > 0);
    a.write("limited/old", b"original");
    let data = vec![0u8; 1024 * 1024];
    let error =
        a.c.replace_file(
            &a.p("limited/old"),
            &mut Cursor::new(data),
            None,
            &mut |_| Ok(()),
        )
        .unwrap_err();
    assert!(error.contains("full"), "{error}");
    assert_eq!(a.content("limited/old"), "original");
    assert_eq!(a.c.list(Path::new(&dir)).unwrap().len(), 1);
}

#[cfg(unix)]
fn socket(session: &Session) -> std::net::TcpStream {
    use std::os::fd::{AsRawFd, BorrowedFd};
    // The session owns this socket for the duration of try_clone_to_owned.
    let fd = unsafe { BorrowedFd::borrow_raw(session.as_raw_fd()) };
    std::net::TcpStream::from(fd.try_clone_to_owned().unwrap())
}

#[cfg(unix)]
#[test]
#[ignore = "requires Badami Linux test VM"]
fn lost_transport_preserves_upload_and_download_targets() {
    use std::net::Shutdown;
    let a = Tree::new(false);
    let data = vec![42u8; CHUNK * 4];
    a.write("upload", b"original");
    a.write("source", &data);
    let session = SftpSession::connect(Arc::new(|| Ok(open(false)))).unwrap();
    let t = token();
    let err = session
        .transfer(&t, |c| {
            let sock = socket(&c.session);
            c.replace_file(&a.p("upload"), &mut Cursor::new(&data), None, &mut |n| {
                if n == CHUNK as u64 {
                    sock.shutdown(Shutdown::Both).unwrap()
                }
                Ok(())
            })
        })
        .unwrap_err();
    assert!(!err.is_empty());
    assert_eq!(a.content("upload"), "original");
    shell(&a.c,&format!("cd {} && for i in $(seq 100);do test -z \"$(find . -name '.badami-*' -print -quit)\" && exit 0;sleep .05;done;exit 1",shell_quote(&a.root)));
    let local =
        std::env::temp_dir().join(format!("badami-interrupted-{:016x}", rand::random::<u64>()));
    fs::create_dir(&local).unwrap();
    let target = local.join("download");
    fs::write(&target, b"original").unwrap();
    session
        .transfer(&t, |c| {
            let sock = socket(&c.session);
            c.download(&a.p("source"), target.to_str().unwrap(), &mut |n, _| {
                if n >= CHUNK as u64 {
                    let _ = sock.shutdown(Shutdown::Both);
                }
                Ok(())
            })
        })
        .unwrap_err();
    assert_eq!(fs::read(&target).unwrap(), b"original");
    assert_eq!(fs::read_dir(&local).unwrap().count(), 1);
    fs::remove_dir_all(local).unwrap();
}

#[cfg(unix)]
#[test]
#[ignore = "requires Badami Linux test VM"]
fn lost_transport_stops_remote_group_and_fails_queued_browsing() {
    use std::net::Shutdown;
    let a = Tree::new(false);
    let worker = open(false);
    let tcp = socket(&worker.session);
    let body=format!("cd {} || exit 1; trap 'rm -f partial;exit 143' TERM; touch partial; echo $$ > pid; sleep 60",shell_quote(&a.root));
    let task = thread::spawn(move || {
        let r = worker.script(
            &sftp_script::Script {
                body: &body,
                limit: None,
            },
            &token(),
        );
        r.map(|_| ())
    });
    let pid=shell(&a.c,&format!("cd {} && for i in $(seq 200);do if test -s pid;then cat pid;exit;fi;sleep .02;done;exit 1",shell_quote(&a.root)));
    tcp.shutdown(Shutdown::Both).unwrap();
    let error = task.join().unwrap().unwrap_err();
    assert!(is_lost(&error), "{error}");
    let check=format!("for i in $(seq 200);do if ! /bin/kill -0 -- -{pid} 2>/dev/null && test ! -e {partial};then exit 0;fi;sleep .02;done; ps -o pid,ppid,pgid,stat,args -g {pid} >&2;ls -la {root} >&2;exit 1",pid=pid.trim(),partial=shell_quote(&a.p("partial")),root=shell_quote(&a.root));
    shell(&a.c, &check);
    let session = SftpSession::connect(Arc::new(|| Ok(open(false)))).unwrap();
    session
        .browse(|c| {
            socket(&c.session).shutdown(Shutdown::Both).unwrap();
            let error = c.sftp.stat(Path::new(".")).unwrap_err();
            Err::<(), _>(c.error("stat", error))
        })
        .unwrap_err();
    let at = Instant::now();
    for _ in 0..5 {
        let e = session
            .browse::<()>(|_| panic!("issued work to a dead server"))
            .unwrap_err();
        assert!(is_lost(&e));
    }
    assert!(at.elapsed() < Duration::from_millis(100));
}

#[test]
#[ignore = "requires Linux VM with sudo for mount and ownership fixtures"]
fn save_preserves_foreign_owner_links_and_bind_mounts() {
    let a = Tree::new(false);
    a.dir("locked");
    a.write("locked/origin", b"first");
    a.write("mounted", b"mount point");
    let root = shell_quote(&a.root);
    shell(
        &a.c,
        &format!(
            "cd {root} && python3 -c {}",
            shell_quote("import os;os.setxattr('locked/origin','user.badami',b'preserved')")
        ),
    );
    shell(&a.c,&format!("cd {root} && sudo chown www-data:$(id -gn) locked/origin && sudo chmod 660 locked/origin && ln locked/origin hard && sudo chmod 555 locked && sudo mount --bind locked/origin mounted"));
    struct Guard<'a>(&'a Tree);
    impl Drop for Guard<'_> {
        fn drop(&mut self) {
            let _ = self.0.c.quick_script(&format!(
                "cd {} && sudo umount mounted; sudo chmod 755 locked",
                shell_quote(&self.0.root)
            ));
        }
    }
    let _guard = Guard(&a);
    let metadata = || {
        shell(
            &a.c,
            &format!("cd {root} && stat -c '%d:%i:%u:%g:%a' locked/origin hard mounted"),
        )
    };
    let before = metadata();
    assert_eq!(
        before
            .lines()
            .collect::<std::collections::HashSet<_>>()
            .len(),
        1
    );
    for (path, value) in [
        ("hard", "first save"),
        ("locked/origin", "inside unwritable folder"),
        ("mounted", "through the mount"),
    ] {
        a.c.replace_file(&a.p(path), &mut Cursor::new(value), None, &mut |_| Ok(()))
            .unwrap();
        for name in ["hard", "locked/origin", "mounted"] {
            assert_eq!(a.content(name), value)
        }
        assert_eq!(metadata(), before);
        assert_eq!(
            shell(
                &a.c,
                &format!(
                    "cd {root} && python3 -c {}",
                    shell_quote("import os;print(os.getxattr('mounted','user.badami').decode())")
                )
            )
            .trim(),
            "preserved"
        );
    }
}

#[test]
#[ignore = "requires Linux VM"]
fn search_and_measure_report_skipped_entries() {
    let a = Tree::new(false);
    a.dir("blocked");
    a.write("blocked/hidden", b"needle");
    shell(
        &a.c,
        &format!(
            "cd {} && chmod 000 blocked && python3 -c {}",
            shell_quote(&a.root),
            shell_quote("open('big','wb').write(b'a'*2097152+b'\\nneedle\\n')")
        ),
    );
    let result:SearchResult=job(&a.c,&token(),json!({"kind":"search","path":a.root,"query":"needle","options":{"caseSensitive":true,"regex":false,"include":null}})).unwrap();
    assert_eq!(
        (result.matches.len(), result.matches[0].line, result.skipped),
        (1, 2, 2)
    );
    let result: Vec<Measure> =
        job(&a.c, &token(), json!({"kind":"measure","paths":[a.root]})).unwrap();
    assert_eq!(result[0].skipped, 1);
    assert_eq!(result[0].files, 1);
    shell(&a.c, &format!("chmod 700 {}", shell_quote(&a.p("blocked"))));
}

/// A web server has to read what a task creates, also in folders the archive doesn't list.
#[test]
#[ignore = "requires Badami Linux test VM"]
fn created_files_follow_the_umask_of_the_user() {
    let a = Tree::new(false);
    a.dir("site");
    a.write("site/index.html", b"hi");
    a.task(json!({"kind":"compress","paths":[a.p("site")],"archive":a.p("site.zip")})).unwrap();
    shell(&a.c, &format!("cd {} && python3 -c \"import zipfile;zipfile.ZipFile('bare.zip','w').writestr('sub/a.txt','x')\"", a.root));
    a.task(json!({"kind":"extract","archive":a.p("bare.zip"),"toDir":a.p("out"),"conflict":"fail"})).unwrap();
    let modes = shell(&a.c, &format!("cd {} && (umask 022; mkdir w; touch w/f); m=$(umask); for p in site.zip out out/sub; do [ -d $p ] && want=$((0777 & ~m)) || want=$((0666 & ~m)); [ $((0$(stat -c %a $p))) = $want ] || echo wrong $p; done", a.root));
    assert_eq!(modes, "");
}
