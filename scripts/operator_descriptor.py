# -*- coding: utf-8 -*-
"""Shared descriptor used by BOTH the offline pack builder and the runtime matcher.

Must stay byte-identical in behaviour between build and query.
dim = 128 (4x4x8 grad-orientation) + 48 (4x4x3 colour means) = 176
"""
import numpy as np
from PIL import Image

DIM = 176
NORM_WH = 64


def inner(im, pct):
    w, h = im.size
    dx, dy = int(w * (1 - pct) / 2), int(h * (1 - pct) / 2)
    return im.crop((dx, dy, w - dx, h - dy))


def cheap(im):
    im = im.convert('RGB').resize((NORM_WH, NORM_WH), Image.LANCZOS)
    a = np.asarray(im).astype(np.float32) / 255.0
    g = a.mean(axis=2)
    gy, gx = np.gradient(g)
    mag = np.hypot(gx, gy)
    ang = (np.arctan2(gy, gx) + np.pi) % np.pi
    bins, cell = 8, 16
    hog = np.zeros((4, 4, bins), dtype=np.float32)
    for cy in range(4):
        for cx in range(4):
            m = mag[cy * cell:(cy + 1) * cell, cx * cell:(cx + 1) * cell].ravel()
            an = ang[cy * cell:(cy + 1) * cell, cx * cell:(cx + 1) * cell].ravel()
            idx = np.minimum((an / np.pi * bins).astype(int), bins - 1)
            np.add.at(hog[cy, cx], idx, m)
    hog = hog.ravel()
    hog /= (np.linalg.norm(hog) + 1e-6)
    cc = a.reshape(4, 16, 4, 16, 3).mean(axis=(1, 3)).ravel()
    cc = cc - cc.mean()
    cc /= (np.linalg.norm(cc) + 1e-6)
    v = np.concatenate([hog, cc * 0.6])
    return (v / (np.linalg.norm(v) + 1e-6)).astype(np.float32)
