// Shared examples let the server check returned values without running student code.
(function(root) {
    'use strict';
    const cases = [
        [0,0,9,9,9,'C2',null], [3,4,0,3,7,'7F','7F'], [-2000,2000,11,0,11,'D3','Z2'],
        [2000,-2000,2,20,20,'9K','9K'], [-126,251,8,7,10,'Z2',null], [730,614,23,12,23,'N8','N8'],
        [-33,-70,0,0,20,'U0','D3'], [12,16,1,1,1,'A5','A5']
    ].map(([x,y,a,b,highScore,code,killer],i)=>[
        {x,y,score:a,code}, {x:i===6?-30:3,y:i===6?-76:4,score:b,code:i===0?code:'B2',
            lastKiller:killer ? {code:killer} : null},
        {width:4000,height:4000,highScore}
    ]);
    const expected = [
        (p,m)=>p.code===m.code?'':'#'+p.code,
        (p,m)=>p.score+' ('+(p.score>m.score?'+':'')+(p.score-m.score)+')',
        (p,m)=>Math.round(Math.hypot(p.x-m.x,p.y-m.y)),
        (p,m)=>p.score<m.score?'green':p.score>m.score?'red':'white',
        (p,m,w)=>p.score===w.highScore,
        (p,m)=>p.code===m.lastKiller?.code,
        (p,m)=>Math.abs(p.score-m.score),
        (p,m,w)=>({x:(p.x/w.width+.5)*160,y:(p.y/w.height+.5)*160})
    ];
    function matches(value, goal) {
        if (typeof goal!=='object') return value===goal;
        return !!value && Number.isFinite(value.x) && Number.isFinite(value.y) &&
            Math.abs(value.x-goal.x)<=.5 && Math.abs(value.y-goal.y)<=.5;
    }
    function valid(level,values) {
        return Number.isInteger(level) && level>=1 && level<=expected.length &&
            Array.isArray(values) && values.length===cases.length &&
            cases.every((args,i)=>matches(values[i],expected[level-1](...args)));
    }
    const speed = level => 1 + level/10;
    const points = level => 1 + level/2;
    // Keep integer scores for the game while carrying the rounding difference
    // to the next pickup. Two 1-point orbs at level one give 2 then 1.
    function orbPoints(player,value) {
        const total=value*points(player.espLevel)+player.espHalf;
        const award=Math.round(total);
        player.espHalf=total-award;
        return award;
    }
    const api={cases,expected,matches,valid,speed,points,orbPoints};
    if (typeof module!=='undefined' && module.exports) module.exports=api;
    else root.EspRewards=api;
})(globalThis);
