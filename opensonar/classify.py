"""Bottom type per cell from echo features (random forest).

Training labels come from simulated ponds only. Before use on real water it must be
retrained with real, labelled echoes.
"""
from pathlib import Path
import pickle
import numpy as np
from scipy.ndimage import uniform_filter

MODEL_PATH = Path(__file__).with_name("bottom_model.pkl")
N_CLASSES = 5


def train(features, labels, seed=0):
    from sklearn.ensemble import RandomForestClassifier
    m = RandomForestClassifier(150, min_samples_leaf=20, class_weight="balanced_subsample",
                               random_state=seed, n_jobs=-1)
    return m.fit(features, labels)


def save(model, path=MODEL_PATH):
    with open(path, "wb") as f:
        pickle.dump(model, f, protocol=5)


def load(path=MODEL_PATH):
    with open(path, "rb") as f:
        model = pickle.load(f)
    model.n_jobs = 1           # small jobs: handing them to other cores takes longer than doing them
    return model


def apply(rec, model):
    k = len(rec.feat_axis)
    prob = np.zeros((k * k, N_CLASSES))
    prob[:, model.classes_] = model.predict_proba(rec.features.reshape(k * k, -1))
    prob = prob.reshape(k, k, -1)
    # neighbours usually share a bottom type
    smooth = np.stack([uniform_filter(prob[..., c], 3, mode="nearest") for c in range(N_CLASSES)], -1)
    prob = .6 * prob + .4 * smooth
    rec.material = prob.argmax(-1)
    rec.confidence = prob.max(-1)
    return rec
