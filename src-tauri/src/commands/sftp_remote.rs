//! Fixed server-side program. Arguments travel as base64 JSON, never as shell syntax.
//! Private staging directories live on the target filesystem. Only finished files
//! are published; archive members are never passed to an extractor with a target path.
pub(super) const PROGRAM: &str = r#"
import base64, contextlib, ctypes, errno, fnmatch, gzip, hashlib, json, os, re, shutil, signal, stat, struct, subprocess, sys, tarfile, tempfile, time, zipfile
from pathlib import Path, PurePosixPath
from urllib.parse import urljoin, urlsplit, unquote
from pwd import getpwnam
from grp import getgrnam

def fail(msg): raise ValueError(msg)
def exists(p): return os.path.lexists(p)
def inside(p, root): return os.path.commonpath([p, root]) == str(root)
def there(names):
    names=list(names); fail('FILE_EXISTS: '+', '.join(names[:5])+(' and %d more'%(len(names)-5) if len(names)>5 else ''))
def required(program, package=None):
    if not shutil.which(program): fail('Install the %s package on the server.'%(package or program))
def checked(args, **kw):
    r=subprocess.run(args,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,**kw)
    if r.returncode: fail('%s stopped with status %d.'%(args[0],r.returncode))
def realdir(path): return path.is_dir() and not path.is_symlink()
def remove(path):
    if realdir(path): shutil.rmtree(path)
    else: path.unlink()

def rename(a,b,flags):
    # RENAME_NOREPLACE closes the race between preflight and publication;
    # RENAME_EXCHANGE also works for two nonempty folders.
    libc=ctypes.CDLL(None,use_errno=True)
    fn=getattr(libc,'renameat2',None)
    if fn is None:
        # Enterprise Linux 7 can have the kernel operation without a glibc wrapper.
        nr={'x86_64':316,'aarch64':276}.get(os.uname().machine)
        if nr is not None:fn=lambda *args:libc.syscall(nr,*args)
    if fn:
        if fn(-100,os.fsencode(a),-100,os.fsencode(b),flags)==0:return
        e=ctypes.get_errno()
        if e==errno.EEXIST:there([b.name])
        if e not in (errno.ENOSYS,errno.EINVAL,errno.ENOTSUP):raise OSError(e,os.strerror(e),str(b))
    if flags==1:
        if not a.is_dir() or a.is_symlink():
            try: os.link(a,b,follow_symlinks=False)
            except FileExistsError:there([b.name])
            a.unlink();return
        fail('The server does not support safe folder publication.')
    if realdir(a) or realdir(b):fail('The server does not support safe folder replacement.')
    os.replace(a,b)

def publish(a,b,replace):
    if replace and exists(b): rename(a,b,2)
    else:rename(a,b,1)

def copy_move(q):
    folder=Path(q['toDir']).resolve(strict=True); how=q['conflict']; moving=q['kind']=='move'
    if not folder.is_dir():fail('Choose a destination folder.')
    plan=[]; skipped=[]; taken=set(); clashes=[]
    for raw in q['paths']:
        p=Path(raw); p=p.parent.resolve(strict=True)/p.name; s=p.lstat(); dst=folder/p.name
        if stat.S_ISDIR(s.st_mode) and inside(folder,p):fail('A folder cannot be placed inside itself.')
        if dst in taken or exists(dst):
            if how=='fail':clashes.append(dst.name);continue
            if how=='skip':skipped.append(str(p));continue
            if how=='keepBoth':
                i=1
                while dst in taken or exists(dst):
                    suffix='' if p.is_dir() and not p.is_symlink() else p.suffix
                    base=p.name[:-len(suffix)] if suffix else p.name
                    dst=folder/(base+' copy'+(' '+str(i) if i>1 else '')+suffix);i+=1
            elif dst in taken or dst==p or (realdir(dst) and inside(p,dst)): fail('Choose a different destination for '+p.name+'.')
        plan.append((p,dst));taken.add(dst)
    if clashes:there(clashes)
    if any(realdir(dst) and inside(src,dst) for _,dst in plan for src,_ in plan):fail('A destination contains a selected source.')
    if moving and any(a!=b and realdir(a) and inside(b,a) for a,_ in plan for b,_ in plan):fail('Select the folder or its contents, not both.')
    created=[]
    for p,dst in plan:
        if moving and (how!='replace' or not exists(dst)):
            try:rename(p,dst,1);created.append(str(dst));continue
            except OSError as e:
                if e.errno!=errno.EXDEV:raise
        with tempfile.TemporaryDirectory(prefix='.badami-',dir=folder) as tmp:
            stage=Path(tmp)/'new';checked(['cp','-a','--',str(p),str(stage)])
            publish(stage,dst,how=='replace');created.append(str(dst))
            if moving:remove(p)
    return dict(created=created,skipped=skipped)

def archive_kind(p):
    n=p.name.lower()
    for ext,kind in [('.tar.gz','tgz'),('.tgz','tgz'),('.tar.xz','txz'),('.tar.bz2','tbz'),('.tar','tar'),('.zip','zip'),('.gz','gz')]:
        if n.endswith(ext):return kind
    fail('Choose a supported archive format.')

def compress(q):
    dest=Path(q['archive']).absolute(); typ=archive_kind(dest)
    if exists(dest):there([dest.name])
    paths=[Path(p).absolute() for p in q['paths']]; names=[p.name for p in paths]
    if not paths:fail('Choose at least one file or folder.')
    if len(set(names))!=len(names):fail('Choose items with different names.')
    if any(realdir(p) and inside(dest.parent.resolve(),p.resolve()) for p in paths):fail('Save the archive outside the folders being compressed.')
    with tempfile.TemporaryDirectory(prefix='.badami-',dir=dest.parent) as tmp:
        stage=Path(tmp)/'archive.zip'
        if typ=='zip':
            with zipfile.ZipFile(str(stage),'w',allowZip64=True) as z:
                for root in paths:
                    for p,s in walk(root):
                        d=stat.S_ISDIR(s.st_mode);l=stat.S_ISLNK(s.st_mode)
                        if not (d or l or stat.S_ISREG(s.st_mode)):fail('Special device files cannot be compressed.')
                        stamp=int(s.st_mtime);dt=time.localtime(max(315619200,min(stamp,4354732798)))[:6]
                        info=zipfile.ZipInfo(str(p.relative_to(root.parent))+('/' if d else ''),dt)
                        info.create_system=3;info.external_attr=(s.st_mode & 0xffff)<<16
                        if 0<=stamp<=0xffffffff:info.extra=struct.pack('<HHBI',0x5455,5,1,stamp)
                        if d or l:z.writestr(info,b'' if d else os.fsencode(os.readlink(str(p))))
                        else:
                            info.compress_type=zipfile.ZIP_DEFLATED;info.file_size=s.st_size
                            with p.open('rb') as src,z.open(info,'w',force_zip64=s.st_size>=2**31) as out:shutil.copyfileobj(src,out,262144)
        elif typ in ('tgz','tar'):
            with tarfile.open(stage,'w:gz' if typ=='tgz' else 'w:') as out:
                for p in paths:out.add(p,arcname=p.name,recursive=True)
        elif typ=='gz' and len(paths)==1 and paths[0].is_file():
            with paths[0].open('rb') as src,stage.open('wb') as f,gzip.GzipFile(filename='',fileobj=f,mode='wb',mtime=int(paths[0].stat().st_mtime)) as out:shutil.copyfileobj(src,out,262144)
        else:fail('Use .zip, .tar, .tar.gz, .tgz, or .gz for one file.')
        publish(stage,dest,False)
    return dict(created=[str(dest)],skipped=[])

def member(name):
    if '\x00' in name or name.startswith(('/','\\')) or '..' in PurePosixPath(name.replace('\\','/')).parts or re.match(r'^[a-zA-Z]:',name):fail('The archive contains an unsafe path.')
    return PurePosixPath(name)

def extract(q):
    archive=Path(q['archive']).absolute();typ=archive_kind(archive);replace=q['conflict']=='replace';dest=Path(q['toDir']).absolute();created=[]
    skipped=[];times={}
    if dest.is_symlink():fail('Choose a real folder, not a link, for the extracted files.')
    # Create the staging area in the nearest existing ancestor. Do not create
    # even the destination directory until every archive member passes validation.
    parent=dest
    while not exists(parent):parent=parent.parent
    parent=parent.resolve(strict=True); dest=dest.resolve()
    with tempfile.TemporaryDirectory(prefix='.badami-',dir=parent) as tmp, contextlib.ExitStack() as files:
        stage=Path(tmp)/'data';stage.mkdir(); entries={};links={};hard={};modes={}
        def add(name,kind,mode,load=None,target=None,mtime=None):
            p=member(name)
            if p==PurePosixPath('.') and kind=='dir':return
            if not p.parts or (p in entries and not(kind=='dir' and entries[p][0]=='dir')):fail('The archive contains conflicting entries.')
            entries[p]=(kind,load);modes[p]=mode & 0o777
            if mtime is not None:times[p]=mtime
            if kind=='link':links[p]=target
            if kind=='hard':hard[p]=target
        if typ=='zip':
            z=files.enter_context(zipfile.ZipFile(str(archive)))
            for m in z.infolist():
                mode=m.external_attr>>16
                # Info-ZIP on Unix stores UTF-8 bytes without marking them.
                name=m.filename
                if not (m.flag_bits & 0x800):
                    try:name=name.encode('cp437').decode('utf8')
                    except UnicodeError:pass
                mtime=time.mktime(m.date_time+(0,0,-1));extra=m.extra
                while len(extra)>=4:
                    tag,n=struct.unpack_from('<HH',extra);data=extra[4:4+n];extra=extra[4+n:]
                    if tag==0x5455 and len(data)>=5 and data[0]&1:mtime=struct.unpack_from('<I',data,1)[0];break
                if stat.S_ISLNK(mode):
                    if m.file_size>4096:fail('Invalid link in archive.')
                    add(name,'link',mode,target=os.fsdecode(z.read(m)),mtime=mtime)
                elif m.is_dir():add(name,'dir',mode or 0o755,mtime=mtime)
                else:add(name,'file',mode or 0o644,lambda m=m:z.open(m),mtime=mtime)
        elif typ=='gz':
            with archive.open('rb') as f:header=f.read(8)
            stamp=struct.unpack('<I',header[4:])[0] if len(header)==8 else 0
            add(archive.name[:-3],'file',0o644,lambda:gzip.open(str(archive),'rb'),mtime=stamp or None)
        else:
            tar=files.enter_context(tarfile.open(str(archive),'r:*'))
            for m in tar:
                if m.isdir():add(m.name,'dir',m.mode,mtime=m.mtime)
                elif m.isfile():add(m.name,'file',m.mode,lambda m=m:tar.extractfile(m),mtime=m.mtime)
                elif m.issym():add(m.name,'link',m.mode,target=m.linkname,mtime=m.mtime)
                elif m.islnk():add(m.name,'hard',m.mode,target=m.linkname,mtime=m.mtime)
                else:fail('Special device files cannot be extracted.')
        for p in entries:
            if any(a in entries and entries[a][0]!='dir' for a in p.parents):fail('An archive entry would write through a link or file.')
        for p,(kind,load) in entries.items():
            path=stage/p;path.parent.mkdir(parents=True,exist_ok=True)
            if kind=='dir':path.mkdir(exist_ok=True)
            if kind=='file':
                with load() as src,path.open('xb') as out:shutil.copyfileobj(src,out,262144)
                path.chmod(modes[p])
                if p in times:os.utime(str(path),(times[p],times[p]))
        for p,target in hard.items():
            try:target=member(target)
            except ValueError:target=None
            if entries.get(target,(None,))[0]=='file':os.link(stage/target,stage/p)
            else:skipped.append(str(p))
        # Resolve each component as it will exist after the merge, including
        # already-existing symlinks before a later '..' in the link target.
        def safe_link(p,target):
            if not target or os.path.isabs(target) or target.startswith('\\') or '\x00' in target:return False
            parts=list(p.parent.parts);todo=list(PurePosixPath(target).parts);hops=0
            while todo:
                part=todo.pop(0)
                if part=='..':
                    if not parts:return False
                    parts.pop();continue
                parts.append(part);current=PurePosixPath(*parts)
                next_target=links.get(current)
                if next_target is None and not exists(stage/current) and (dest/current).is_symlink():
                    next_target=os.readlink(dest/current)
                if next_target is not None:
                    hops+=1
                    if hops>40 or not next_target or next_target.startswith(('/','\\')) or '\x00' in next_target:return False
                    parts.pop();todo=list(PurePosixPath(next_target).parts)+todo
            return True
        for p,target in links.items():
            if safe_link(p,target):
                os.symlink(target,stage/p)
                if p in times:os.utime(str(stage/p),(times[p],times[p]),follow_symlinks=False)
            else:skipped.append(str(p))
        top=sorted(child.name for child in stage.iterdir());clash=[n for n in top if exists(dest/n)]
        if clash and not replace:there(clash)
        def merge(src,dst,dry):
            if exists(dst) and realdir(src) and realdir(dst):
                for child in src.iterdir():merge(child,dst/child.name,dry)
            elif exists(dst) and realdir(src)!=realdir(dst):fail('A folder and a file have the same name: '+dst.name)
            elif not dry:publish(src,dst,replace)
        for n in top:merge(stage/n,dest/n,True)
        dest.mkdir(parents=True,exist_ok=True)
        for n in top:merge(stage/n,dest/n,False);created.append(str(dest/n))
        for p in sorted((p for p,(kind,_) in entries.items() if kind=='dir'),key=lambda p:len(p.parts),reverse=True):
            dst=dest/p;dst.chmod(modes[p])
            if p in times:os.utime(str(dst),(times[p],times[p]))
    return dict(created=created,skipped=skipped)

def walk(root,skipped=None):
    todo=[root]
    while todo:
        p=todo.pop()
        try:
            s=p.lstat();yield p,s
            if stat.S_ISDIR(s.st_mode):
                with os.scandir(str(p)) as items:todo.extend(Path(e.path) for e in items)
        except (PermissionError,FileNotFoundError):
            if skipped is None or p==root:raise
            skipped[0]+=1

def permissions(q):
    mode=q.get('mode');user=q.get('owner');group=q.get('group');recursive=q['recursive'];skipped=[]
    uid=(int(user) if user.isdecimal() else getpwnam(user).pw_uid) if user else -1
    gid=(int(group) if group.isdecimal() else getgrnam(group).gr_gid) if group else -1
    if mode is None and uid<0 and gid<0:fail('Choose permissions or an owner to change.')
    for path in q['paths']:
        root=Path(path)
        for p,s in (walk(root) if recursive else [(root,root.lstat())]):
            if stat.S_ISLNK(s.st_mode):skipped.append(str(p));continue
            if uid>=0 or gid>=0:os.chown(p,uid,gid,follow_symlinks=False)
            if mode is not None:p.chmod(mode|((mode & 0o444)>>2) if recursive and stat.S_ISDIR(s.st_mode) else mode)
    return dict(created=[],skipped=skipped)

def web_url(url):
    u=urlsplit(url)
    if u.scheme not in ('http','https') or not u.hostname or any(ord(c)<32 or ord(c)==127 for c in url):fail('Use an http or https URL.')
    return u

def download(q):
    url=q['url'];u=web_url(url);name=q.get('name') or unquote(u.path.rsplit('/',1)[-1]) or 'download';folder=Path(q['toDir']);dest=folder/name
    if name in ('.','..') or '/' in name or '\\' in name or '\x00' in name:fail('Choose a file name without folders.')
    if exists(dest) and not q['replace']:there([name])
    if realdir(dest):fail('The destination is a folder.')
    with tempfile.TemporaryDirectory(prefix='.badami-',dir=folder) as tmp:
        stage=Path(tmp)/'download'
        if shutil.which('curl'):
            checked(['curl','-q','--fail','--silent','--show-error','--location','--proto','=http,https','--proto-redir','=http,https','--max-redirs','10','--globoff','--connect-timeout','15','--speed-time','60','--speed-limit','1','-o',str(stage),'--',url])
        else:
            required('wget','curl or wget');env=dict(os.environ,LC_ALL='C')
            for _ in range(11):
                web_url(url)
                r=subprocess.run(['wget','--no-config','--no-hsts','--max-redirect=0','--server-response','--timeout=30','--tries=1','-O',str(stage),'--',url],stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,env=env)
                if not r.returncode:break
                loc=re.search(rb'^  Location:\s*([^\r\n]+)',r.stderr,re.M|re.I)
                if not loc:fail('wget could not download the URL. Check the address or install curl.')
                url=urljoin(url,loc.group(1).decode().strip())
            else:fail('Too many redirects.')
        publish(stage,dest,q['replace'])
    return dict(created=[str(dest)],skipped=[])

def search(q):
    root=Path(q['path']);opts=q['options'];globs=[s.strip() for s in (opts.get('include') or '').split(',') if s.strip()];query=q['query'];matches=[]
    pat=re.compile(query if opts['regex'] else re.escape(query),0 if opts['caseSensitive'] else re.I)
    skipped=[0]
    for p,s in walk(root,skipped):
        if not stat.S_ISREG(s.st_mode) or (globs and not any(fnmatch.fnmatchcase(p.name,g) for g in globs)):continue
        try:
            with p.open('rb') as f:
                if b'\0' in f.peek(8192):continue
                n=0
                while True:
                    line=f.readline(1048577)
                    if not line:break
                    n+=1
                    if len(line)>1048576:
                        skipped[0]+=1
                        while line and not line.endswith(b'\n'):line=f.readline(1048576)
                        continue
                    text=line.decode('utf8','replace').rstrip('\r\n');m=pat.search(text)
                    if m:
                        if len(matches)==500:return dict(matches=matches,truncated=True,skipped=skipped[0])
                        start=max(0,m.start()-100);matches.append(dict(path=str(p),line=n,text=text[start:start+500]))
        except (PermissionError,FileNotFoundError):
            if p==root:raise
            skipped[0]+=1
    return dict(matches=matches,truncated=False,skipped=skipped[0])

def execute(q):
    kind=q['kind']
    if kind in ('copy','move'):return copy_move(q)
    if kind=='compress':return compress(q)
    if kind=='extract':return extract(q)
    if kind=='permissions':return permissions(q)
    if kind=='downloadUrl':return download(q)
    if kind=='search':return search(q)
    if kind=='measure':
        out=[]
        for raw in q['paths']:
            files=dirs=size=0;root=Path(raw);skipped=[0]
            for p,s in walk(root,skipped):
                if stat.S_ISDIR(s.st_mode):dirs+=p!=root
                else:files+=1;size+=s.st_size
            out.append(dict(path=raw,size=size,files=files,folders=dirs,skipped=skipped[0]))
        return out
    if kind=='checksum':
        p=Path(q['path']);h=hashlib.sha256()
        try:
            try:m=hashlib.md5(usedforsecurity=False)
            except TypeError:m=hashlib.md5()
        except ValueError:m=None
        if not p.is_file():fail('Choose a regular file to calculate its checksum.')
        with p.open('rb') as f:
            for chunk in iter(lambda:f.read(262144),b''):
                h.update(chunk)
                if m:m.update(chunk)
        return dict(md5=m.hexdigest() if m else None,sha256=h.hexdigest())
    fail('Unknown file task.')

def run(encoded):
    def stop(*args):raise KeyboardInterrupt
    signal.signal(signal.SIGTERM,stop)
    try:
        result=execute(json.loads(base64.b64decode(encoded)))
        # Unix surrogate escapes cannot cross a JSON string boundary.
        def clean(x):
            if isinstance(x,str):
                try:x.encode('utf8');return x
                except UnicodeEncodeError:return os.fsencode(x).decode('utf8','replace')+'\0'
            if isinstance(x,dict):return {k:clean(v) for k,v in x.items()}
            if isinstance(x,list):return [clean(v) for v in x]
            return x
        print(json.dumps(clean(result),ensure_ascii=True))
    except KeyboardInterrupt:sys.exit(130)
    except (OSError,ValueError,KeyError,RuntimeError,tarfile.TarError,zipfile.BadZipFile,re.error) as e:
        print(str(e),file=sys.stderr);sys.exit(1)
    except Exception as e:
        print('The server could not finish this task (%s).'%type(e).__name__,file=sys.stderr);sys.exit(1)
"#;
