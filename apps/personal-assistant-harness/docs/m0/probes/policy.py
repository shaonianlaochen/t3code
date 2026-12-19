"""Synthetic policy counterexamples and Standard short-context price fixtures."""
from recovery import check
from decimal import Decimal as D
def quote(i,c,w30,w12,o,model='sol'):
    if min(i,c,w30,w12,o)<0 or c+w30+w12>i or i>272000:
        raise ValueError('out of fixture scope')
    a,b,d,e,f={'sol':('2','.1','2.5','5','10'),'astra':('8','.4','10','20','40')}[model]
    return sum(D(n)*D(p) for n,p in zip([i-c-w30-w12,c,w30,w12,o],[a,b,d,e,f]))/10**6
check(quote(12000,4000,3000,4000,1000),D('0.0399'),'Sol USD')
check(quote(12000,4000,3000,4000,1000,'astra'),D('0.1596'),'Astra USD')
def gate(origin='human',payer='p1',account='a1',scope={'read'},model='m1',reserve=2,available=3):
    return origin=='human' and payer=='p1' and account=='a1' and scope<={'read'} and model=='m1' and 0<=reserve<=available
check(gate(),True,'allowed control')
for k,v in dict(origin='research',payer='p2',account='a2',scope={'write'},model='fallback',reserve=4).items():
    check(gate(**{k:v}),False,'deny '+k)
def notify(due=True,quiet=False,duplicate=False,remaining=1,muted=False):
    return due and not (quiet or duplicate or muted) and remaining>0
check(notify(),True,'notification control')
for k,v in dict(due=False,quiet=True,duplicate=True,remaining=0,muted=True).items():
    check(notify(**{k:v}),False,'suppress '+k)
