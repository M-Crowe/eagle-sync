const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');
const cors = require('cors');

/**
 * Thin Eagle 4.0 Plugin API HTTP Bridge Server.
 * Listens exclusively on loopback (127.0.0.1:0) and authenticates requests
 * from the Rust sidecar via `X-Bridge-Token`.
 *
 * All Eagle library/folder/tag/item operations go strictly through the official
 * `eagle` Plugin API; `.library/metadata.json` is NEVER modified directly.
 */
class BridgeServer {
  constructor({ eagleApi, bridgeToken, onImportLog } = {}) {
    this.eagle = eagleApi || null;
    this.bridgeToken = bridgeToken || crypto.randomBytes(24).toString('hex');
    this.onImportLog = typeof onImportLog === 'function' ? onImportLog : () => {};
    this.httpServer = null;
    this.port = null;
    this.running = false;
  }

  _requireEagle() {
    if (!this.eagle) {
      throw new Error('Eagle Plugin API is not available in current runtime');
    }
    return this.eagle;
  }

  _verifyBridgeToken(req, res, next) {
    const provided = req.get('x-bridge-token');
    if (!provided || !this.bridgeToken) {
      return res.status(401).json({ ok: false, error: 'Missing X-Bridge-Token' });
    }
    const a = Buffer.from(String(provided), 'utf8');
    const b = Buffer.from(String(this.bridgeToken), 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ ok: false, error: 'Invalid X-Bridge-Token' });
    }
    return next();
  }

  async resolveLibraryInfo() {
    const eagle = this._requireEagle();
    let libInfo = null;
    if (typeof eagle.library?.info === 'function') {
      try {
        libInfo = await eagle.library.info();
      } catch {
        libInfo = null;
      }
    }

    const libraryPath =
      (eagle.library && eagle.library.path) ||
      (libInfo && libInfo.path) ||
      '';

    const derivedName = libraryPath
      ? path.basename(libraryPath).replace(/\.library$/i, '')
      : '';

    const libraryName =
      (eagle.library && eagle.library.name) ||
      (libInfo && (libInfo.name || libInfo.libraryName)) ||
      derivedName ||
      'Eagle Library';

    return { libraryName, libraryPath };
  }

  /**
   * Normalize Eagle folders into a deduplicated hierarchical tree and collect valid IDs.
   * Handles both flat arrays (linked via `parent`) and pre-nested trees (linked via `children`).
   */
  _buildFolderTree(rawFolders) {
    const nodeMap = new Map();
    const childToParent = new Map();
    const order = [];

    const visit = (folder, parentIdFromTree = null) => {
      if (!folder || !folder.id) return;
      const id = String(folder.id);
      if (!nodeMap.has(id)) {
        order.push(id);
        nodeMap.set(id, {
          id,
          name: folder.name || 'Untitled Folder',
          icon: folder.icon || '',
          icon_color: folder.icon_color || folder.iconColor || '',
          children: []
        });
      }

      const declaredParent = folder.parent ? String(folder.parent) : parentIdFromTree;
      if (declaredParent && declaredParent !== id && !childToParent.has(id)) {
        childToParent.set(id, declaredParent);
      }

      if (Array.isArray(folder.children)) {
        for (const child of folder.children) {
          visit(child, id);
        }
      }
    };

    for (const folder of rawFolders || []) {
      visit(folder, null);
    }

    const roots = [];
    for (const id of order) {
      const node = nodeMap.get(id);
      const parentId = childToParent.get(id);
      if (parentId && nodeMap.has(parentId)) {
        nodeMap.get(parentId).children.push(node);
      } else {
        roots.push(node);
      }
    }

    return {
      tree: roots,
      validIds: new Set(nodeMap.keys())
    };
  }

  _cleanTags(tags) {
    return Array.isArray(tags)
      ? [...new Set(tags.map((t) => String(t).trim()).filter(Boolean))]
      : [];
  }

  _sanitizeFilenameBase(name) {
    return String(name || '')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 64);
  }

  async _validateFolderIds(folders) {
    const eagle = this._requireEagle();
    const normalizedFolders = Array.isArray(folders)
      ? [...new Set(folders.map((f) => String(f).trim()).filter(Boolean))]
      : [];

    if (normalizedFolders.length > 0) {
      const rawFolders = await eagle.folder.getAll();
      const { validIds } = this._buildFolderTree(rawFolders);
      const invalidIds = normalizedFolders.filter((id) => !validIds.has(id));
      if (invalidIds.length > 0) {
        const err = new Error(
          `Folder ID(s) [${invalidIds.join(', ')}] do not belong to the active Eagle library "${eagle.library?.name || ''}"`
        );
        err.code = 'INVALID_FOLDER_ID';
        err.statusCode = 400;
        throw err;
      }
    }
    return normalizedFolders;
  }

  async getInternalMeta() {
    const eagle = this._requireEagle();
    const { libraryName, libraryPath } = await this.resolveLibraryInfo();

    const [rawFolders, rawTags] = await Promise.all([
      eagle.folder.getAll(),
      eagle.tag.get()
    ]);

    const { tree: folders } = this._buildFolderTree(rawFolders);

    const tags = (Array.isArray(rawTags) ? rawTags : [])
      .map((tag) => ({
        name: String(tag.name || ''),
        count: Number(tag.count) || 0,
        color: tag.color || ''
      }))
      .filter((tag) => tag.name.length > 0)
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        return a.name.localeCompare(b.name);
      });

    return {
      library_name: libraryName,
      library_path: libraryPath,
      folders,
      tags
    };
  }

  async importFile(tempPath, meta = {}) {
    const eagle = this._requireEagle();
    if (!tempPath || typeof tempPath !== 'string' || !fs.existsSync(tempPath)) {
      const err = new Error(`Temp file does not exist: ${tempPath}`);
      err.statusCode = 400;
      throw err;
    }

    const {
      filename = '',
      name = '',
      folders = [],
      tags = [],
      star = 0,
      annotation = '',
      website = ''
    } = meta || {};

    const normalizedFolders = await this._validateFolderIds(folders);
    const cleanTags = Array.isArray(tags)
      ? [...new Set(tags.map((t) => String(t).trim()).filter(Boolean))]
      : [];

    const rawBaseSource = String(name || filename || path.basename(tempPath)).trim();
    const parsedBase = path.parse(rawBaseSource).name;
    const itemName = (parsedBase || rawBaseSource).trim();

    const addOptions = {
      tags: cleanTags,
      folders: normalizedFolders
    };
    if (itemName) {
      addOptions.name = itemName;
    }
    if (annotation && String(annotation).trim()) {
      addOptions.annotation = String(annotation).trim();
    }
    if (website && String(website).trim()) {
      addOptions.website = String(website).trim();
    }

    const itemId = await eagle.item.addFromPath(tempPath, addOptions);
    if (!itemId) {
      throw new Error('eagle.item.addFromPath did not return an itemId');
    }

    const parsedStar = Number.parseInt(star, 10);
    const clampedStar = Number.isFinite(parsedStar) ? Math.max(0, Math.min(5, parsedStar)) : 0;

    if (clampedStar > 0) {
      const item = await eagle.item.getById(itemId);
      if (item) {
        item.star = clampedStar;
        await item.save();
      }
    }

    return String(itemId);
  }

  async updateItem(payload = {}) {
    const eagle = this._requireEagle();
    const rawIds = [];
    if (Array.isArray(payload.item_ids)) {
      rawIds.push(...payload.item_ids);
    }
    if (payload.item_id) {
      rawIds.push(payload.item_id);
    } else if (payload.id) {
      rawIds.push(payload.id);
    }

    const targetIds = [...new Set(rawIds.map((id) => String(id).trim()).filter(Boolean))];
    if (targetIds.length === 0) {
      const err = new Error('Missing item_id or item_ids');
      err.statusCode = 400;
      throw err;
    }

    const hasFolders = payload.folders !== undefined && payload.folders !== null;
    const validatedFolders = hasFolders ? await this._validateFolderIds(payload.folders) : null;

    const hasTagsReplace = payload.tags !== undefined && payload.tags !== null;
    const replacedTags = hasTagsReplace ? this._cleanTags(payload.tags) : null;
    const tagsAdd = Array.isArray(payload.tags_add) ? this._cleanTags(payload.tags_add) : [];
    const tagsRemove = Array.isArray(payload.tags_remove)
      ? new Set(this._cleanTags(payload.tags_remove))
      : null;
    const hasTagsDelta = tagsAdd.length > 0 || (tagsRemove && tagsRemove.size > 0);

    const hasStar = payload.star !== undefined && payload.star !== null;
    const parsedStar = hasStar ? Number.parseInt(payload.star, 10) : 0;
    const clampedStar = hasStar
      ? (Number.isFinite(parsedStar) ? Math.max(0, Math.min(5, parsedStar)) : 0)
      : 0;

    const hasAnnotation = payload.annotation !== undefined && payload.annotation !== null;
    const rawWebsite = payload.website !== undefined ? payload.website : payload.url;
    const hasWebsite = rawWebsite !== undefined && rawWebsite !== null;

    const updatedIds = [];
    const failed = [];
    let lastError = null;
    let missingCount = 0;

    // Update sequentially so Eagle IndexedDB transactions do not contend.
    for (const id of targetIds) {
      try {
        const item = await eagle.item.getById(id);
        if (!item) {
          failed.push(id);
          missingCount += 1;
          lastError = `Item "${id}" not found`;
          continue;
        }

        if (hasFolders) {
          item.folders = [...validatedFolders];
        }

        if (hasTagsReplace || hasTagsDelta) {
          let nextTags = hasTagsReplace
            ? [...replacedTags]
            : this._cleanTags(Array.isArray(item.tags) ? item.tags : []);
          if (tagsAdd.length > 0) {
            const existingSet = new Set(nextTags);
            for (const tag of tagsAdd) {
              if (!existingSet.has(tag)) {
                existingSet.add(tag);
                nextTags.push(tag);
              }
            }
          }
          if (tagsRemove && tagsRemove.size > 0) {
            nextTags = nextTags.filter((tag) => !tagsRemove.has(tag));
          }
          item.tags = nextTags;
        }

        if (hasStar) {
          item.star = clampedStar;
        }

        if (hasAnnotation) {
          item.annotation = String(payload.annotation);
        }

        if (hasWebsite) {
          item.url = String(rawWebsite);
        }

        await item.save();
        updatedIds.push(id);
      } catch (err) {
        failed.push(id);
        lastError = err?.message || String(err);
      }
    }

    if (targetIds.length === 1 && updatedIds.length === 0) {
      const err = new Error(lastError || `Item "${targetIds[0]}" not found`);
      err.code = missingCount === 1 ? 'ITEM_NOT_FOUND' : 'UPDATE_FAILED';
      err.statusCode = missingCount === 1 ? 404 : 500;
      err.failed = failed;
      throw err;
    }

    return {
      ok: updatedIds.length > 0,
      updated_ids: updatedIds,
      failed,
      error: failed.length > 0 ? (lastError || 'Some items failed to update') : null
    };
  }

  async createNote(payload = {}) {
    const eagle = this._requireEagle();
    const rawTitle =
      payload.title !== undefined && payload.title !== null ? String(payload.title).trim() : '';
    const rawWebsite = payload.website !== undefined ? payload.website : payload.url;
    const website =
      rawWebsite !== undefined && rawWebsite !== null ? String(rawWebsite).trim() : '';
    const annotation =
      payload.annotation !== undefined && payload.annotation !== null
        ? String(payload.annotation).trim()
        : '';

    if (!rawTitle && !website && !annotation) {
      const err = new Error('Note requires title, website, or annotation');
      err.statusCode = 400;
      throw err;
    }

    const folders = await this._validateFolderIds(payload.folders || []);
    const tags = this._cleanTags(payload.tags);
    const parsedStar = Number.parseInt(payload.star ?? 0, 10);
    const clampedStar = Number.isFinite(parsedStar) ? Math.max(0, Math.min(5, parsedStar)) : 0;

    const isHttpUrl = /^https?:\/\/\S+/i.test(website);
    let noteName = rawTitle;
    if (!noteName && isHttpUrl) {
      try {
        noteName = new URL(website).hostname || website;
      } catch {
        noteName = website;
      }
    }
    if (!noteName) {
      const firstLine =
        annotation
          .split(/\r?\n/)
          .map((s) => s.trim())
          .find(Boolean) || '';
      noteName = firstLine.slice(0, 48) || 'Quick Note';
    }

    let itemId = null;
    let displayFilename = noteName;

    if (isHttpUrl) {
      const bookmarkOpts = {
        name: noteName,
        tags,
        folders
      };
      if (annotation) {
        bookmarkOpts.annotation = annotation;
      }

      if (typeof eagle.item?.addBookmark === 'function') {
        try {
          itemId = await eagle.item.addBookmark(website, bookmarkOpts);
        } catch {
          itemId = null;
        }
      }

      if (!itemId) {
        const base = this._sanitizeFilenameBase(noteName) || 'bookmark';
        const tempUrlPath = path.join(
          os.tmpdir(),
          `${base}-${crypto.randomUUID().slice(0, 8)}.url`
        );
        const urlBody = `[InternetShortcut]\r\nURL=${website}\r\n`;
        fs.writeFileSync(tempUrlPath, urlBody, 'utf8');
        try {
          itemId = await eagle.item.addFromPath(tempUrlPath, {
            ...bookmarkOpts,
            website
          });
        } catch {
          const tempTxtPath = path.join(
            os.tmpdir(),
            `${base}-${crypto.randomUUID().slice(0, 8)}.txt`
          );
          const txtBody = [rawTitle, website, annotation].filter(Boolean).join('\n\n');
          fs.writeFileSync(tempTxtPath, txtBody, 'utf8');
          try {
            itemId = await eagle.item.addFromPath(tempTxtPath, {
              ...bookmarkOpts,
              website
            });
          } finally {
            try {
              fs.unlinkSync(tempTxtPath);
            } catch {
              // ignore
            }
          }
        } finally {
          try {
            fs.unlinkSync(tempUrlPath);
          } catch {
            // ignore
          }
        }
      }
    } else {
      const base = this._sanitizeFilenameBase(noteName) || 'note';
      const tempTxtPath = path.join(
        os.tmpdir(),
        `${base}-${crypto.randomUUID().slice(0, 8)}.txt`
      );
      const txtBody = [rawTitle, website, annotation].filter(Boolean).join('\n\n');
      fs.writeFileSync(tempTxtPath, txtBody, 'utf8');
      displayFilename = `${noteName}.txt`;
      try {
        const addOpts = {
          name: noteName,
          tags,
          folders
        };
        if (annotation) addOpts.annotation = annotation;
        if (website) addOpts.website = website;
        itemId = await eagle.item.addFromPath(tempTxtPath, addOpts);
      } finally {
        try {
          fs.unlinkSync(tempTxtPath);
        } catch {
          // ignore
        }
      }
    }

    if (!itemId) {
      throw new Error('Eagle failed to create note item');
    }

    if (clampedStar > 0) {
      const item = await eagle.item.getById(String(itemId));
      if (item) {
        item.star = clampedStar;
        await item.save();
      }
    }

    return { itemId: String(itemId), displayFilename };
  }

  _buildApp() {
    const app = express();
    app.use(cors({ origin: true }));
    app.use(express.json({ limit: '4mb' }));

    const auth = (req, res, next) => this._verifyBridgeToken(req, res, next);

    app.get('/internal/meta', auth, async (_req, res) => {
      try {
        const meta = await this.getInternalMeta();
        res.json(meta);
      } catch (err) {
        res.status(err.statusCode || 500).json({
          ok: false,
          error: err.message || 'Failed to read Eagle metadata'
        });
      }
    });

    app.post('/internal/import', auth, async (req, res) => {
      const { temp_path: tempPath, meta } = req.body || {};
      const displayFilename = meta?.filename || meta?.name || (tempPath ? path.basename(tempPath) : 'unknown');
      try {
        const itemId = await this.importFile(tempPath, meta);
        this.onImportLog({
          filename: displayFilename,
          item_id: itemId,
          status: 'success',
          timestamp: Date.now()
        });
        res.json({ ok: true, item_id: itemId });
      } catch (err) {
        this.onImportLog({
          filename: displayFilename,
          status: 'error',
          error: err.message || String(err),
          timestamp: Date.now()
        });
        res.status(err.statusCode || 500).json({
          ok: false,
          error: err.message || 'Import failed'
        });
      }
    });

    app.post('/internal/item/update', auth, async (req, res) => {
      try {
        const result = await this.updateItem(req.body || {});
        res.json(result);
      } catch (err) {
        res.status(err.statusCode || 500).json({
          ok: false,
          updated_ids: [],
          failed: Array.isArray(err.failed) ? err.failed : [],
          error: err.message || 'Update failed'
        });
      }
    });

    app.post('/internal/note', auth, async (req, res) => {
      const body = req.body || {};
      const fallbackName = body.title || body.website || 'Note';
      try {
        const { itemId, displayFilename } = await this.createNote(body);
        this.onImportLog({
          filename: displayFilename || fallbackName,
          item_id: itemId,
          status: 'success',
          timestamp: Date.now()
        });
        res.json({ ok: true, item_id: itemId });
      } catch (err) {
        this.onImportLog({
          filename: fallbackName,
          status: 'error',
          error: err.message || String(err),
          timestamp: Date.now()
        });
        res.status(err.statusCode || 500).json({
          ok: false,
          error: err.message || 'Create note failed'
        });
      }
    });

    return app;
  }

  async start() {
    if (this.running) return this.port;
    const app = this._buildApp();
    this.httpServer = http.createServer(app);
    this.httpServer.requestTimeout = 0;

    await new Promise((resolve, reject) => {
      this.httpServer.once('error', reject);
      this.httpServer.listen(0, '127.0.0.1', () => {
        this.httpServer.removeListener('error', reject);
        const addr = this.httpServer.address();
        this.port = addr && typeof addr === 'object' ? addr.port : null;
        this.running = true;
        resolve();
      });
    });

    return this.port;
  }

  async stop() {
    if (!this.running) return;
    this.running = false;
    if (this.httpServer) {
      await new Promise((resolve) => {
        this.httpServer.close(() => resolve());
      });
      this.httpServer = null;
    }
    this.port = null;
  }
}

module.exports = {
  BridgeServer
};
