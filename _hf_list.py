from huggingface_hub import HfApi
api = HfApi()
files = api.list_repo_files("Chuhaojin/SuSuInterActs", repo_type="dataset")
print("total files:", len(files))
import collections
pref = collections.Counter(f.split("/")[0] for f in files)
print(pref)
for f in files[:40]:
    print(f)
