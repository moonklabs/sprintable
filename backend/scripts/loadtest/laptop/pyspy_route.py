import collections,re,sys
tot=0; inc=collections.Counter(); route=collections.Counter(); lib=collections.Counter()
for line in open(sys.argv[1]):
    stack,_,n=line.rstrip().rpartition(' ')
    try: n=int(n)
    except: continue
    tot+=n; fr=stack.split(';'); seen=set(); r=None
    for f in fr:
        m=re.match(r'(.+?) \((app/[^:]+):\d+\)', f)
        if m:
            k=f"{m.group(1)} ({m.group(2)})"
            if k not in seen: inc[k]+=n; seen.add(k)
            if r is None and m.group(2).startswith(('app/routers','app/services','app/dependencies','app/core','app/middleware')): r=k
    route[r or ('(event loop idle)' if fr[-1].startswith('Runner.run') or 'select' in fr[-1] else '(framework only)')]+=n
    leafm=re.match(r'.+? \(([a-z_]+)/', fr[-1]); lib[leafm.group(1) if leafm else fr[-1][:30]]+=n
print('total',tot)
print('-- first app frame'); [print(f"{v/tot*100:5.1f}% {k}") for k,v in route.most_common(22)]
print('-- app inclusive'); [print(f"{v/tot*100:5.1f}% {k}") for k,v in inc.most_common(30)]
print('-- leaf library'); [print(f"{v/tot*100:5.1f}% {k}") for k,v in lib.most_common(10)]
