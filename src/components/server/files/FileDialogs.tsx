import type { FileEditor } from "@/hooks/useFileEditor";
import { isDirty } from "@/hooks/useFileEditor";
import type { FileManagerSession } from "@/hooks/useFileManager";
import { isWithin, joinRemotePath, parentPath } from "@/lib/remoteFiles";
import { CompressDialog, ExtractDialog } from "./dialogs/ArchiveDialogs";
import { DeleteDialog } from "./dialogs/DeleteDialog";
import { UsernameContext } from "./dialogs/FormDialog";
import { DownloadUrlDialog, LinkDialog, NewEntryDialog, RenameDialog } from "./dialogs/NameDialogs";
import { PermissionsDialog } from "./dialogs/PermissionsDialog";
import { CannotOpenDialog, ImagePreview, TextPreview } from "./dialogs/PreviewDialogs";
import { PropertiesDialog } from "./dialogs/PropertiesDialog";
import { ConflictDialog, UploadDialog } from "./dialogs/TransferDialogs";
import type { ExternalEditor } from "./useExternalEditor";
import type { FileActions } from "./useFileActions";
import type { FileUploads } from "./useFileUploads";
import type { useFolderSizes } from "./useFolderSizes";

interface FileDialogsProps {
  fm: FileManagerSession;
  editor: FileEditor;
  external: ExternalEditor;
  actions: FileActions;
  uploads: FileUploads;
  sizes: ReturnType<typeof useFolderSizes>;
  serverName: string;
  username: string;
}

/** The dialog that is open, if any. Questions of running work wait for their turn. */
export function FileDialogs(props: FileDialogsProps) {
  return (
    <UsernameContext value={props.username}>
      <OpenDialog {...props} />
    </UsernameContext>
  );
}

function OpenDialog({ fm, editor, external, actions, uploads, sizes, serverName, username }: FileDialogsProps) {
  const { dialog, setDialog, conflict } = actions;
  const ssh = fm.protocol === "sftp";
  const onClose = () => setDialog(null);
  const takenIn = (folder: string) =>
    new Set(folder === fm.browser.path ? fm.browser.entries?.map((e) => e.name) : []);
  const created = (folder: string, name: string) => {
    if (folder === fm.browser.now.current.path) fm.browser.reveal(joinRemotePath(folder, name));
  };

  if (!dialog) {
    // A new one for each, so that no state stays behind
    if (conflict) return <ConflictDialog key={conflict.names} conflict={conflict} serverName={serverName} />;
    if (!uploads.pending) return null;
    return (
      <UploadDialog
        upload={uploads.pending}
        serverName={serverName}
        onConfirm={uploads.confirm}
        onClose={uploads.cancel}
      />
    );
  }

  switch (dialog.type) {
    case "newFile":
    case "newFolder": {
      const { folder } = dialog;
      return (
        <NewEntryDialog
          kind={dialog.type === "newFile" ? "file" : "folder"}
          folder={folder}
          onCreate={async (name) => {
            await (dialog.type === "newFile" ? fm.createFile(folder, name) : fm.mkdir(folder, name));
            created(folder, name);
          }}
          onClose={onClose}
        />
      );
    }
    case "link":
      return (
        <LinkDialog
          folder={dialog.folder}
          onCreate={async (name, target) => {
            await fm.createLink(dialog.folder, name, target);
            created(dialog.folder, name);
          }}
          onClose={onClose}
        />
      );
    case "downloadUrl":
      return (
        <DownloadUrlDialog
          folder={dialog.folder}
          onDownload={(url, name) =>
            void actions.perform({ kind: "downloadUrl", url, toDir: dialog.folder, name, replace: false })
          }
          onClose={onClose}
        />
      );
    case "rename":
      return (
        <RenameDialog
          entry={dialog.entry}
          onRename={(name) => actions.renameTo(dialog.entry, name)}
          onClose={onClose}
        />
      );
    case "delete": {
      const { entries } = dialog;
      const paths = entries.map((e) => e.path);
      return (
        <DeleteDialog
          entries={entries}
          serverName={serverName}
          username={username}
          measure={ssh ? fm.measure : null}
          unsaved={editor.tabs
            .filter((t) => isDirty(t) && paths.some((p) => isWithin(t.path, p)))
            .map((t) => t.name)}
          onDelete={async () => {
            if (ssh) {
              void actions.perform({ kind: "delete", paths });
              return;
            }
            try {
              for (const entry of entries) {
                await fm.deleteOne(entry);
                external.drop([entry.path]);
              }
            } finally {
              fm.changed(paths.map(parentPath));
            }
          }}
          onClose={onClose}
        />
      );
    }
    case "compress": {
      const folder = parentPath(dialog.entries[0].path);
      return (
        <CompressDialog
          entries={dialog.entries}
          folder={folder}
          taken={takenIn(folder)}
          onCompress={(archive) =>
            void actions.perform({ kind: "compress", paths: dialog.entries.map((e) => e.path), archive })
          }
          onClose={onClose}
        />
      );
    }
    case "extract":
      return (
        <ExtractDialog
          entry={dialog.entry}
          folder={parentPath(dialog.entry.path)}
          taken={takenIn(parentPath(dialog.entry.path))}
          onExtract={(toDir) =>
            void actions.perform({ kind: "extract", archive: dialog.entry.path, toDir, conflict: "fail" })
          }
          onClose={onClose}
        />
      );
    case "permissions":
      return (
        <PermissionsDialog
          entries={dialog.entries}
          home={fm.home}
          onApply={(task) => void actions.perform(task)}
          onClose={onClose}
        />
      );
    case "properties":
      return (
        <PropertiesDialog
          entries={dialog.entries}
          sessionId={fm.sessionId}
          details={ssh ? fm.details : null}
          sizes={sizes.sizes}
          onMeasure={(paths) => void sizes.count(paths)}
          onClose={onClose}
        />
      );
    case "image":
    case "text": {
      const { entry } = dialog;
      const common = {
        entry,
        onEdit: () => {
          onClose();
          void actions.edit(entry);
        },
        onDownload: () => {
          onClose();
          void actions.download([entry]);
        },
        onClose,
      };
      return dialog.type === "image" ? (
        <ImagePreview {...common} read={fm.readImage} />
      ) : (
        <TextPreview
          {...common}
          read={fm.readFile}
          onNotText={(reason) => setDialog({ type: "cannotOpen", entry, reason })}
        />
      );
    }
    case "cannotOpen":
      return (
        <CannotOpenDialog
          entry={dialog.entry}
          reason={dialog.reason}
          onCodeEditor={() => {
            onClose();
            void external.open(dialog.entry.path);
          }}
          onDownload={() => {
            onClose();
            void actions.download([dialog.entry]);
          }}
          onClose={onClose}
        />
      );
  }
}
