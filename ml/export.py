"""Packs a trained model for the app: python ml/export.py <dir>/model.pt public/scan/parts.model (or species.model)

Batch normalisation is folded into the weights, which are stored as bytes. See src/scan/model.ts."""
import json, struct, sys
import numpy as np
import torch

m = torch.load(sys.argv[1], map_location='cpu', weights_only=True)
net, names = m['net'], m['names']
convs = sorted({int(k.split('.')[1]) for k in net if k.startswith('body.') and net[k].dim() == 4})
layers, blobs = [], []


def block(w, b):
    w = w.reshape(w.shape[0], -1).numpy()
    scale = np.maximum(np.abs(w).max(1), 1e-8) / 127
    blobs.extend([scale.astype('<f4').tobytes(), b.numpy().astype('<f4').tobytes(), np.round(w / scale[:, None]).astype('i1').tobytes()])


for n, i in enumerate(convs):
    w, k = net[f'body.{i}.weight'], f'body.{i + 1}.'
    g = net[k + 'weight'] / (net[k + 'running_var'] + 1e-5).sqrt()
    # Widening layers halve the picture, except the last; the others keep it (train.py, Net).
    stride = 2 if w.shape[0] != w.shape[1] and i != convs[-1] else 1
    layers.append([w.shape[1], w.shape[0], stride])
    block(w * g[:, None, None, None], net[k + 'bias'] - net[k + 'running_mean'] * g)
block(net['head.weight'], net['head.bias'])
head = json.dumps({'version': 1, 'names': names, 'size': m.get('size', 96), **({'view': m['view']} if 'view' in m else {}), 'layers': layers, 'features': net['head.weight'].shape[1]}).encode()
with open(sys.argv[2], 'wb') as f:
    f.write(struct.pack('<I', len(head)) + head + b''.join(blobs))
print(layers, f'{sum(map(len, blobs)) / 1024:.0f} KB')
