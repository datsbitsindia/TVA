const bcrypt = require('bcrypt');
const { db } = require('../database/init');
const activity = require('../services/activityService');
const masterService = require('../services/masterService');
const reliabilityService = require('../services/reliabilityService');

exports.page = async (req, res) => {
    const u = req.session.user;
    const profile = await db.prepare('SELECT * FROM users WHERE id=?').get(u.id);
    const myReliability = await reliabilityService.getUserReliabilityScore(u.id, u.organization_id || 1);
    res.render('profile', {
        profile,
        myReliability,
        error: null,
        success: req.query.saved ? 'Profile updated' : null
    });
};

exports.save = async (req, res) => {
    const { name, phone = '', department = '', designation = '' } = req.body;
    if (!name) return res.status(400).render('error', { message: 'Name is required' });
    const deptObj = await masterService.findOrCreateDepartment(department);
    const desigObj = await masterService.findOrCreateDesignation(designation);
    const deptId = deptObj ? deptObj.id : null;
    const desigId = desigObj ? desigObj.id : null;
    const deptName = deptObj ? deptObj.name : department;
    const desigName = desigObj ? desigObj.name : designation;
    await db.prepare('UPDATE users SET name=?,phone=?,department=?,designation=?,department_id=?,designation_id=? WHERE id=?')
        .run(name, phone, deptName, desigName, deptId, desigId, req.session.user.id);
    req.session.user.name = name;
    await activity.log(req.session.user.id, 'Profile Updated');
    res.redirect('/profile?saved=1');
};

exports.password = async (req, res) => {
    const u = req.session.user;
    const user = await db.prepare('SELECT * FROM users WHERE id=?').get(u.id);
    const myReliability = await reliabilityService.getUserReliabilityScore(u.id, u.organization_id || 1);
    if (!await bcrypt.compare(req.body.currentPassword || '', user.password)) {
        return res.status(400).render('profile', { profile: user, myReliability, error: 'Current password is incorrect', success: null });
    }
    if (String(req.body.newPassword || '').length < 8) {
        return res.status(400).render('profile', { profile: user, myReliability, error: 'New password must be at least 8 characters', success: null });
    }
    await db.prepare('UPDATE users SET password=? WHERE id=?').run(await bcrypt.hash(req.body.newPassword, 12), user.id);
    await activity.log(user.id, 'Password Changed');
    res.redirect('/profile?saved=1');
};
