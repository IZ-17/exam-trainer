import zipfile, re, json, html
from lxml import etree
W='http://schemas.openxmlformats.org/wordprocessingml/2006/main'
M='http://schemas.openxmlformats.org/officeDocument/2006/math'
def w(t): return '{%s}%s'%(W,t)
def m(t): return '{%s}%s'%(M,t)
z=zipfile.ZipFile('/mnt/user-data/uploads/300_тест_итоговый_русский.docx')
body=etree.fromstring(z.read('word/document.xml')).find(w('body'))
OBJ_TEXT='H<sub>A</sub>(B)'   # decoded from OLE Equation.3 (MTEF) + WMF preview: H, subscript A, (B)

def esc(s): return s.replace('&','&amp;').replace('<','&lt;').replace('>','&gt;')

# ---- OMML -> marked text
def omml(el):
    out=''
    for c in el:
        t=etree.QName(c).localname
        if t=='r': out+=esc(''.join(x.text or '' for x in c.findall(m('t'))))
        elif t=='f':
            n=omml(c.find(m('num'))); d=omml(c.find(m('den'))); out+='(%s/%s)'%(n,d)
        elif t=='sSub': out+=omml(c.find(m('e')))+'<sub>'+omml(c.find(m('sub')))+'</sub>'
        elif t=='sSup': out+=omml(c.find(m('e')))+'<sup>'+omml(c.find(m('sup')))+'</sup>'
        elif t=='func':
            name=omml(c.find(m('fName'))); arg=omml(c.find(m('e')))
            if not (arg.startswith('(') and arg.endswith(')') and arg.count('(')==1): arg='('+arg+')'
            out+=name+arg
        elif t in ('rPr','ctrlPr','fPr','sSubPr','sSupPr','funcPr'): pass
        elif t in ('e','num','den','sub','sup','fName'): out+=omml(c)
        else: raise SystemExit('unknown omml '+t)
    return out

def run_bold(r):
    rpr=r.find(w('rPr'))
    if rpr is None: return False
    b=rpr.find(w('b'))
    return b is not None and b.get(w('val')) not in ('0','false')

def para(p):
    """-> (marked text, bold_all_text_runs, has_obj)"""
    s='';bolds=[];obj=False
    for ch in p:
        if ch.tag==w('r'):
            rpr=ch.find(w('rPr')); va=None
            if rpr is not None and rpr.find(w('vertAlign')) is not None: va=rpr.find(w('vertAlign')).get(w('val'))
            t=''
            for c in ch:
                if c.tag==w('t'): t+=c.text or ''
                elif c.tag==w('tab'): t+=' '
                elif c.tag==w('object'): t+='\u0000OBJ\u0000'; obj=True
            if t.strip(): bolds.append(run_bold(ch))
            t=esc(t)
            if t and va=='subscript': t='<sub>'+t+'</sub>'
            elif t and va=='superscript': t='<sup>'+t+'</sup>'
            s+=t
        elif ch.tag==m('oMath'): s+=omml(ch)
        elif ch.tag in (w('pPr'),w('bookmarkStart'),w('bookmarkEnd'),w('proofErr')): pass
        else: raise SystemExit('unknown para child '+ch.tag)
    s=s.replace('\u0000OBJ\u0000',OBJ_TEXT)
    s=re.sub(r'[\s\u00a0]+',' ',s).strip()
    s=s.replace('</sub><sub>','').replace('</sup><sup>','')
    return s,(bool(bolds) and all(bolds)),obj

def cell_text(tc):
    return re.sub(r'\s+',' ',' '.join(para(p)[0] for p in tc.findall(w('p')))).strip()

def table(tbl):
    rows=[]
    for tr in tbl.findall(w('tr')):
        row=[]
        for tc in tr.findall(w('tc')):
            pr=tc.find(w('tcPr')); cs=1; vm=None
            if pr is not None:
                g=pr.find(w('gridSpan')); v=pr.find(w('vMerge'))
                if g is not None: cs=int(g.get(w('val')))
                if v is not None: vm=v.get(w('val')) or 'continue'
            row.append(dict(t=cell_text(tc),cs=cs,vm=vm))
        rows.append(row)
    # resolve vertical merges -> rowspan
    for ri,row in enumerate(rows):
        for ci,c in enumerate(row):
            c['rs']=1
    # (vMerge continuation cells occupy a position at same column index here since no colspans precede them)
    for ri,row in enumerate(rows):
        for ci,c in enumerate(row):
            if c['vm']=='restart':
                k=ri+1
                while k<len(rows) and rows[k][ci]['vm']=='continue': c['rs']+=1; k+=1
    out=[]
    for row in rows:
        r=[]
        for c in row:
            if c['vm']=='continue': continue
            cell={'t':c['t']}
            if c['cs']>1: cell['cs']=c['cs']
            if c['rs']>1: cell['rs']=c['rs']
            r.append(cell)
        out.append(r)
    return out

LAB=re.compile(r'^([а-д])\s*\)\s*')
qs=[];cur=None;issues=[]
for ch in body:
    if ch.tag==w('p'):
        ppr=ch.find(w('pPr')); num=None
        if ppr is not None and ppr.find(w('numPr')) is not None:
            nid=ppr.find(w('numPr')).find(w('numId')); num=nid.get(w('val')) if nid is not None else None
        text,bold,obj=para(ch)
        if num=='1':
            cur=dict(question=text,tables=[],opts=[],obj=obj); qs.append(cur); continue
        if cur is None or not text: continue
        mm=LAB.match(text)
        if mm: cur['opts'].append(dict(label=mm.group(1),text=LAB.sub('',text,1).strip(),bold=bold))
        else: issues.append((len(qs),'unlabelled paragraph',text[:60]))
    elif ch.tag==w('tbl') and cur is not None:
        cur['tables'].append(table(ch))

# validations
for i,q in enumerate(qs,1):
    if len(q['opts'])!=5: issues.append((i,'options!=5',len(q['opts'])))
    if [o['label'] for o in q['opts']]!=list('абвгд'): issues.append((i,'labels',[o['label'] for o in q['opts']]))
    b=[o['label'] for o in q['opts'] if o['bold']]
    if b!=['а']: issues.append((i,'bold marking',b))
    for o in q['opts']:
        if not o['text']: issues.append((i,'empty option',o['label']))
    texts=[o['text'] for o in q['opts']]
    if len(set(texts))!=len(texts): issues.append((i,'duplicate option texts',texts))
if len(qs)!=300: issues.append((0,'count',len(qs)))
print('questions',len(qs),'issues',issues)

data=[]
for i,q in enumerate(qs,1):
    d=dict(id=i,blockId=(i-1)//50+1,question=q['question'])
    if q['tables']: d['tables']=q['tables']
    d['answers']=[dict(id='q%d-%s'%(i,'abcde'[k]),text=o['text']) for k,o in enumerate(q['opts'])]
    d['correctAnswerId']='q%d-a'%i
    data.append(d)
json.dump(data,open('questions.json','w',encoding='utf8'),ensure_ascii=False,indent=1)
print('written', len(json.dumps(data,ensure_ascii=False)))
